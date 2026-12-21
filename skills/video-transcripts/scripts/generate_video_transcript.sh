#!/usr/bin/env bash
set -euo pipefail

usage() {
  cat <<'EOF'
Usage: generate_video_transcript.sh <video-path-or-url> [--title TITLE] [--frames DIR] [--debug-dir DIR] [--zoom START-END] [--fps N] [--no-asr]
Downloads/reads a video (local, X/Twitter, Linear, GitHub, Screencastify), cuts 1fps frames & 3x3 sheets into --frames DIR, extracts speech.wav + speech.txt (best-effort ASR), and writes frames-brief.md.
EOF
}

[[ "${1:-}" == "" || "${1:-}" == "--help" || "${1:-}" == "-h" ]] && { usage; exit 0; }

INPUT="$1"; shift
TITLE=""; FRAMES_DIR=""; DEBUG_DIR=""; ZOOM=""; FPS=""; NO_ASR=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    --title) TITLE="${2:-}"; shift 2 ;;
    --frames) FRAMES_DIR="${2:-}"; shift 2 ;;
    --debug-dir) DEBUG_DIR="${2:-}"; shift 2 ;;
    --zoom) ZOOM="${2:-}"; shift 2 ;;
    --fps) FPS="${2:-}"; shift 2 ;;
    --no-asr) NO_ASR=1; shift ;;
    *) echo "Unknown argument: $1" >&2; usage >&2; exit 1 ;;
  esac
done

WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/video-transcripts.XXXXXX")"
trap 'rm -rf "$WORK_DIR"' EXIT
[[ -n "$DEBUG_DIR" ]] && mkdir -p "$DEBUG_DIR"

linear_cookie_header() {
  [[ -n "${LINEAR_COOKIE_HEADER:-}" ]] && { printf '%s\n' "$LINEAR_COOKIE_HEADER"; return 0; }
  local db="${LINEAR_COOKIES_DB:-$HOME/Library/Application Support/Linear/Cookies}"
  [[ -f "$db" ]] || return 0
  python3 - "$db" <<'PY'
import sqlite3, sys
try:
    conn = sqlite3.connect(f"file:{sys.argv[1]}?mode=ro", uri=True)
    rows = conn.execute("select name, value from cookies where host_key = '.linear.app' and length(value) > 0 order by name").fetchall()
    if rows:
        print("; ".join(f"{n}={v}" for n, v in rows))
except sqlite3.Error:
    pass
PY
}

github_auth_header() {
  local token="${GITHUB_TOKEN:-${GH_TOKEN:-}}"
  [[ -z "$token" ]] && command -v gh >/dev/null 2>&1 && token="$(gh auth token 2>/dev/null || true)"
  [[ -n "$token" ]] && printf 'Authorization: Bearer %s\n' "$token" || true
}

download_to_path() {
  local source="$1" dest="$2"; shift 2
  curl -L --fail --silent --show-error "$@" "$source" -o "$dest"
}

append_query() {
  local url="$1" q="$2"
  [[ -z "$q" ]] && printf '%s\n' "$url" || printf '%s%s%s\n' "$url" "$([[ "$url" == *"?"* ]] && echo '&' || echo '?')" "$q"
}

has_video_stream() {
  [[ -n "$(ffprobe -v error -select_streams v -show_entries stream=index -of csv=p=0 "$1" 2>/dev/null)" ]]
}

screencastify_recording_id() {
  [[ "$1" =~ screencastify\.com/(watch|v)/([^/?#]+) ]] && printf '%s\n' "${BASH_REMATCH[2]}"
}

x_status_id() {
  [[ "$1" =~ ^https?://(www\.|mobile\.)?(x\.com|twitter\.com)/(i/web|[^/?#]+)/status/([0-9]+) ]] && printf '%s\n' "${BASH_REMATCH[4]}"
}

rewrite_hls_playlist() {
  python3 - "$@" <<'PY'
import os, re, sys
mode = sys.argv[1]
if mode == "master":
    inp, out, child_list = sys.argv[2:5]
    children, rewritten = [], []
    def local_child(uri):
        name = os.path.basename(uri.split("?", 1)[0])
        if name and uri not in children:
            children.append(uri)
        return name
    for line in open(inp, encoding="utf-8").read().splitlines():
        s = line.strip()
        if s.startswith("#EXT-X-MEDIA:"):
            rewritten.append(re.sub(r'URI="([^"]+)"', lambda m: f'URI="{local_child(m.group(1))}"', line))
        elif not s or s.startswith("#"):
            rewritten.append(line)
        elif s.endswith(".m3u8") or ".m3u8?" in s:
            rewritten.append(local_child(s))
        else:
            rewritten.append(line)
    open(out, "w", encoding="utf-8").write("\n".join(rewritten) + "\n")
    open(child_list, "w", encoding="utf-8").write("\n".join(children) + ("\n" if children else ""))
else:
    inp, out, prefix, query = sys.argv[2:6]
    prefix = prefix.rstrip("/") + "/"
    def signed(uri):
        if uri.startswith(("data:", "file:")):
            return uri
        base = uri if uri.startswith(("http://", "https://")) else prefix + uri.lstrip("/")
        return f"{base}{'&' if '?' in base else '?'}{query}" if query else base
    rewritten = []
    for line in open(inp, encoding="utf-8").read().splitlines():
        s = line.strip()
        if s.startswith("#EXT-X-MAP:"):
            rewritten.append(re.sub(r'URI="([^"]+)"', lambda m: f'URI="{signed(m.group(1))}"', line))
        elif not s or s.startswith("#"):
            rewritten.append(line)
        else:
            rewritten.append(signed(s))
    open(out, "w", encoding="utf-8").write("\n".join(rewritten) + "\n")
PY
}

download_screencastify_watch() {
  local source="$1" dest="$2" rec_id
  rec_id="$(screencastify_recording_id "$source")"
  for cmd in jq ffmpeg; do command -v "$cmd" >/dev/null 2>&1 || { echo "Screencastify downloads require $cmd." >&2; return 1; }; done

  local meta="$WORK_DIR/screencastify.json"
  download_to_path "https://umbrella.svc.screencastify.com/api/umbrellaService/watch/$rec_id" "$meta"
  local hls_url auth_query prefix
  hls_url="$(jq -r '.manifest.hlsUrl // empty' "$meta")"
  auth_query="$(jq -r '.manifest.auth.query // empty' "$meta")"
  prefix="$(jq -r '.manifest.auth.prefix // empty' "$meta")"
  [[ -n "$hls_url" ]] || { echo "Screencastify watch metadata did not include an HLS manifest URL." >&2; return 1; }
  [[ -z "$prefix" ]] && prefix="${hls_url%/*}/"

  local hls_dir="$WORK_DIR/screencastify-hls"
  mkdir -p "$hls_dir"
  download_to_path "$(append_query "$hls_url" "$auth_query")" "$hls_dir/master.remote.m3u8"
  rewrite_hls_playlist master "$hls_dir/master.remote.m3u8" "$hls_dir/master.m3u8" "$hls_dir/children.txt"

  while IFS= read -r child_uri; do
    [[ -z "$child_uri" ]] && continue
    local name child_url
    name="$(basename "${child_uri%%\?*}")"
    child_url="$(append_query "$([[ "$child_uri" =~ ^https?:// ]] && echo "$child_uri" || echo "$prefix$child_uri")" "$auth_query")"
    download_to_path "$child_url" "$hls_dir/$name.remote"
    rewrite_hls_playlist child "$hls_dir/$name.remote" "$hls_dir/$name" "$prefix" "$auth_query"
  done < "$hls_dir/children.txt"

  ffmpeg -hide_banner -loglevel error -y -protocol_whitelist file,http,https,tcp,tls,crypto -allowed_extensions ALL \
    -i "$hls_dir/master.m3u8" -map 0:v:0 -map 0:a:0? -c copy "$dest"
  if [[ -n "$DEBUG_DIR" ]]; then
    cp "$meta" "$DEBUG_DIR/screencastify.json"
    cp -R "$hls_dir" "$DEBUG_DIR/screencastify-hls"
  fi
}

download_x_video() {
  local source="$1" dest="$2" status_id
  status_id="$(x_status_id "$source")"
  if command -v jq >/dev/null 2>&1; then
    local meta="$WORK_DIR/fxtwitter.json" direct_url
    if curl -sSL --fail --max-time 15 "https://api.fxtwitter.com/i/status/$status_id" -o "$meta" 2>/dev/null; then
      direct_url="$(jq -r '.tweet.media.videos[0].url // .tweet.quote.media.videos[0].url // empty' "$meta")"
      if [[ -n "$direct_url" ]] && download_to_path "$direct_url" "$dest" 2>/dev/null; then
        has_video_stream "$dest" && return 0
        rm -f "$dest"
      fi
    fi
  fi
  local ytdlp_cmd=() extra_args=()
  if command -v yt-dlp >/dev/null 2>&1; then ytdlp_cmd=(yt-dlp)
  elif command -v uvx >/dev/null 2>&1; then ytdlp_cmd=(uvx --quiet yt-dlp)
  else echo "Failed to download X video $source: fxtwitter had no direct MP4 and neither yt-dlp nor uvx is installed." >&2; return 1
  fi
  [[ -n "${X_YTDLP_COOKIES_BROWSER:-}" ]] && extra_args+=(--cookies-from-browser "$X_YTDLP_COOKIES_BROWSER")
  "${ytdlp_cmd[@]}" --no-warnings --no-playlist -f "bestvideo[ext=mp4]+bestaudio[ext=m4a]/best[ext=mp4]/best" \
    --merge-output-format mp4 ${extra_args[@]+"${extra_args[@]}"} -o "$dest" "$source" >/dev/null
}

download_input_if_needed() {
  local source="$1"
  [[ "$source" =~ ^https?:// ]] || { printf '%s\n' "$source"; return 0; }
  local ext dest
  ext="$(basename "${source%%\?*}")"; ext="${ext##*.}"; [[ "$ext" == "$source" ]] && ext="bin"
  dest="$WORK_DIR/input.$ext"

  if x_status_id "$source" >/dev/null; then
    dest="$WORK_DIR/input.mp4"; download_x_video "$source" "$dest"
  elif screencastify_recording_id "$source" >/dev/null; then
    dest="$WORK_DIR/input.mp4"; download_screencastify_watch "$source" "$dest"
  elif [[ "$source" == *"uploads.linear.app"* ]]; then
    local cookie; cookie="$(linear_cookie_header)"
    if [[ -n "$cookie" ]]; then download_to_path "$source" "$dest" -H "Cookie: $cookie"
    else download_to_path "$source" "$dest" || { echo "Failed to download Linear upload. Set LINEAR_COOKIE_HEADER or LINEAR_COOKIES_DB, or open Linear desktop." >&2; return 1; }
    fi
  elif [[ "$source" == *"github.com/user-attachments/"* || "$source" == *"private-user-images.githubusercontent.com"* || "$source" == *"private-attachments.githubusercontent.com"* || "$source" == *"media.githubusercontent.com/media/attachments/"* ]]; then
    local auth; auth="$(github_auth_header)"
    if [[ -n "$auth" ]]; then download_to_path "$source" "$dest" -H "$auth" || download_to_path "$source" "$dest"
    else download_to_path "$source" "$dest" || { echo "Failed to download GitHub attachment. Set GITHUB_TOKEN/GH_TOKEN or run gh auth login." >&2; return 1; }
    fi
  else
    download_to_path "$source" "$dest"
  fi
  has_video_stream "$dest" || { echo "Downloaded file from $source is not a readable video stream." >&2; return 1; }
  printf '%s\n' "$dest"
}

transcribe_speech_wav() {
  local wav="$1" out_txt="$2"
  [[ "$NO_ASR" -eq 1 || "${VIDEO_TRANSCRIPTS_ASR:-1}" == "0" ]] && return 1
  local py_cmd=()
  if python3 -c "import faster_whisper" >/dev/null 2>&1; then py_cmd=(python3)
  elif command -v uvx >/dev/null 2>&1; then py_cmd=(uvx --quiet --from python --with faster-whisper python3)
  else return 1
  fi
  "${py_cmd[@]}" - "$wav" "$out_txt" "${VIDEO_TRANSCRIPTS_WHISPER_MODEL:-base}" <<'PY' >/dev/null 2>&1
import sys, wave, numpy as np
from faster_whisper import WhisperModel
wav_path, out_txt, model_name = sys.argv[1:4]
with wave.open(wav_path, "rb") as wf:
    audio = np.frombuffer(wf.readframes(wf.getnframes()), dtype=np.int16).astype(np.float32) / 32768.0
if audio.size == 0:
    sys.exit(2)
try:
    model = WhisperModel(model_name, device="cpu", compute_type="int8", local_files_only=True)
except Exception:
    model = WhisperModel(model_name, device="cpu", compute_type="int8")
fmt = lambda s: f"{max(0, int(s)) // 60:02d}:{max(0, int(s)) % 60:02d}"
lines = [f"[{fmt(s.start)}-{fmt(s.end)}] {t}" for s in model.transcribe(audio, vad_filter=False)[0] if (t := (s.text or "").strip())]
if not lines:
    sys.exit(2)
open(out_txt, "w", encoding="utf-8").write("\n".join(lines) + "\n")
PY
}

escape_xml_attr() {
  local v="$1"
  v="${v//&/&amp;}"; v="${v//\"/&quot;}"; v="${v//</&lt;}"; v="${v//>/&gt;}"
  printf '%s' "$v"
}

write_frames_brief() {
  {
    printf '# Transcribe "%s" from its frames\n\nTranscribe this recording from the frames in %s. Read only that folder.\n\n' "$TITLE" "$FRAMES_DIR"
    printf -- '- `frames/tSSSS.png` is the frame at second SSSS, so `[00:12]` is `t0012.png`.\n'
    printf -- '- `sheet-SSSS-SSSS.png` shows the nine seconds its name spans in one image.\n'
    [[ -n "$SPEECH_TXT" ]] && printf -- '- `%s` is the timestamped local ASR speech transcript (`[MM:SS-MM:SS]`). Read it for spoken narration and verify UI terms against frames.\n' "$(basename "$SPEECH_TXT")"
    if [[ -n "$RECORDING" ]]; then
      printf -- '- `%s` is the recording with sound. Open only for speech; take every on-screen fact from frames. If your reader cannot play audio, use `%s` when present or omit speech.\n\n' "$(basename "$RECORDING")" "${SPEECH_TXT:+$(basename "$SPEECH_TXT")}"
    else
      printf -- '- The recording has no sound.\n\n'
    fi
    cat <<'EOF'
1. Open every sheet.
2. Open the full frame wherever a sheet is too small to read (formatting, caret, selection, popup, candidate window). Judge text formatting only from a full frame.
3. Write the transcript.

Rules:
- Use [MM:SS] timestamps; one concise line per visible action, UI transition, or audible speech.
- Quote legible UI text; describe only visible behavior and observable responses; never invent hidden state or motives.
- Collapse active typing into final stable text unless intermediate edits are the bug; skip repetitive scroll lines unless revealing the bug.
- Target ~15-35 high-signal lines for a 2-5 minute product video.

Return only this XML, with no Markdown fences:

EOF
    printf '<video-transcripts>\n<video-transcript title="%s">\n[00:00] (Sentence.)\n</video-transcript>\n</video-transcripts>\n' "$(escape_xml_attr "$TITLE")"
  } > "$BRIEF"
}

VIDEO_PATH="$(download_input_if_needed "$INPUT")"
[[ -f "$VIDEO_PATH" ]] || { echo "Video not found: $VIDEO_PATH" >&2; exit 1; }
[[ -z "$FRAMES_DIR" ]] && FRAMES_DIR="$(mktemp -d "${TMPDIR:-/tmp}/video-frames.XXXXXX")"
SCRIPT_DIR="$(dirname "${BASH_SOURCE[0]}")"

if [[ -n "$ZOOM" ]]; then
  zoom_args=(--output "$FRAMES_DIR" --zoom "$ZOOM")
  [[ -n "$FPS" ]] && zoom_args+=(--fps "$FPS")
  bash "$SCRIPT_DIR/video_frames.sh" "$VIDEO_PATH" "${zoom_args[@]}"
  exit 0
fi

bash "$SCRIPT_DIR/video_frames.sh" "$VIDEO_PATH" --output "$FRAMES_DIR" >/dev/null
echo "Frames: $FRAMES_DIR (frames/t0012.png is 00:12; sheet-SSSS-SSSS.png shows nine seconds)" >&2

if [[ -z "$TITLE" ]]; then
  TITLE="$(basename "$VIDEO_PATH")"; TITLE="${TITLE%.*}"
fi

RECORDING=""; SPEECH_TXT=""
if [[ -n "$(ffprobe -v error -select_streams a -show_entries stream=index -of csv=p=0 "$VIDEO_PATH")" ]]; then
  if ffmpeg -hide_banner -loglevel error -y -i "$VIDEO_PATH" -map 0:a:0 -af aresample=async=1:first_pts=0 -ac 1 -ar 16000 "$FRAMES_DIR/speech.wav"; then
    RECORDING="$FRAMES_DIR/speech.wav"
    transcribe_speech_wav "$RECORDING" "$FRAMES_DIR/speech.txt" && SPEECH_TXT="$FRAMES_DIR/speech.txt" || true
  else
    echo "Could not extract the sound track, so the transcript leaves speech out." >&2
  fi
fi

BRIEF="$FRAMES_DIR/frames-brief.md"
write_frames_brief
printf 'Frames: %s\nBrief: %s\n' "$FRAMES_DIR" "$BRIEF"
[[ -n "$SPEECH_TXT" ]] && printf 'Speech: %s\n' "$SPEECH_TXT" || true
