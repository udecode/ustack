#!/usr/bin/env bash
set -euo pipefail

usage() {
  cat <<'EOF'
Usage: video_frames.sh <video-path> --output DIR [--zoom START-END] [--fps N]
Writes DIR/metadata.json, 1fps DIR/frames/tSSSS.png, and 3x3 DIR/sheet-SSSS-SSSS.png.
With --zoom START-END (s or MM:SS) and --fps N (1..10, default 4), writes DIR/zoom-*/ without overwriting 1fps frames.
EOF
}

[[ "${1:-}" == "" || "${1:-}" == "--help" || "${1:-}" == "-h" ]] && { usage; exit 0; }

VIDEO="$1"; shift
OUTPUT=""; ZOOM=""; FPS=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --output) OUTPUT="${2:-}"; shift 2 ;;
    --zoom) ZOOM="${2:-}"; shift 2 ;;
    --fps) FPS="${2:-}"; shift 2 ;;
    *) echo "Unknown argument: $1" >&2; usage >&2; exit 1 ;;
  esac
done

parse_seconds() {
  if [[ "$1" =~ ^([0-9]+):([0-9]{1,2})(\.[0-9]+)?$ ]]; then
    printf '%s%s\n' "$((10#${BASH_REMATCH[1]} * 60 + 10#${BASH_REMATCH[2]}))" "${BASH_REMATCH[3]}"
  elif [[ "$1" =~ ^[0-9]+(\.[0-9]+)?$ ]]; then
    printf '%s\n' "$1"
  else
    return 1
  fi
}

[[ -n "$OUTPUT" ]] || { usage >&2; exit 1; }
[[ -f "$VIDEO" ]] || { echo "Video not found: $VIDEO" >&2; exit 1; }
for cmd in ffmpeg ffprobe; do command -v "$cmd" >/dev/null 2>&1 || { echo "video_frames.sh requires $cmd." >&2; exit 1; }; done

mkdir -p "$OUTPUT"
OUTPUT="$(cd "$OUTPUT" && pwd -P)"
SCALE_VF="scale='if(gt(iw,ih),min(1568,iw),-2)':'if(gt(iw,ih),-2,min(1568,ih))'"
TILE_VF="scale=480:480:force_original_aspect_ratio=decrease,tile=3x3:padding=6:margin=6:color=white"

if [[ -n "$ZOOM" ]]; then
  [[ "$ZOOM" =~ ^([^-]+)-([^-]+)$ ]] || { echo "Invalid --zoom range (expected START-END): $ZOOM" >&2; exit 1; }
  zoom_start="$(parse_seconds "${BASH_REMATCH[1]}")" || { echo "Invalid --zoom start time: ${BASH_REMATCH[1]}" >&2; exit 1; }
  zoom_end="$(parse_seconds "${BASH_REMATCH[2]}")" || { echo "Invalid --zoom end time: ${BASH_REMATCH[2]}" >&2; exit 1; }
  zoom_fps="${FPS:-4}"
  [[ "$zoom_fps" =~ ^[1-9]$|^10$ ]] || { echo "Invalid --fps (expected integer 1..10): $zoom_fps" >&2; exit 1; }
  zoom_dur="$(awk -v s="$zoom_start" -v e="$zoom_end" 'BEGIN { d = e - s; if (d <= 0) exit 1; printf "%.3f", d }')" || { echo "Invalid --zoom range (end must be greater than start): $ZOOM" >&2; exit 1; }

  zoom_slug="zoom-$(printf '%s-%s' "$zoom_start" "$zoom_end" | tr ':.' '__')-${zoom_fps}fps"
  zoom_dir="$OUTPUT/$zoom_slug"
  mkdir -p "$zoom_dir"
  rm -f "$zoom_dir"/z*.png "$OUTPUT/${zoom_slug}-sheet-"*.png

  ffmpeg -hide_banner -loglevel error -y -ss "$zoom_start" -t "$zoom_dur" -i "$VIDEO" -vf "fps=${zoom_fps},${SCALE_VF}" -start_number 0 "$zoom_dir/z%04d.png"
  zoom_count="$(find "$zoom_dir" -name 'z*.png' | wc -l | tr -d ' ')"
  if [[ "$zoom_count" -gt 0 ]]; then
    ffmpeg -hide_banner -loglevel error -y -framerate "$zoom_fps" -start_number 0 -i "$zoom_dir/z%04d.png" -vf "$TILE_VF" -fps_mode passthrough -start_number 0 "$OUTPUT/${zoom_slug}-sheet-%04d.png"
  fi
  zoom_sheets="$(find "$OUTPUT" -maxdepth 1 -name "${zoom_slug}-sheet-*.png" | wc -l | tr -d ' ')"
  printf 'OUTPUT=%s\nZOOM_DIR=%s\nZOOM_FRAMES=%s\nZOOM_SHEETS=%s\n' "$OUTPUT" "$zoom_dir" "$zoom_count" "$zoom_sheets"
  exit 0
fi

mkdir -p "$OUTPUT/frames"
rm -f "$OUTPUT"/frames/t*.png "$OUTPUT"/sheet-*.png
ffprobe -v error -show_format -show_streams -of json "$VIDEO" > "$OUTPUT/metadata.json"

duration="$(ffprobe -v error -show_entries format=duration -of csv=p=0 "$VIDEO")"
length_limit=()
[[ "$duration" =~ ^[0-9]+(\.[0-9]+)?$ ]] && length_limit=(-t "$duration")

ffmpeg -hide_banner -loglevel error -y -i "$VIDEO" ${length_limit[@]+"${length_limit[@]}"} -vf "fps=1,${SCALE_VF}" -start_number 0 "$OUTPUT/frames/t%04d.png"
frame_count="$(find "$OUTPUT/frames" -name 't*.png' | wc -l | tr -d ' ')"
ffmpeg -hide_banner -loglevel error -y -framerate 1 -start_number 0 -i "$OUTPUT/frames/t%04d.png" -vf "$TILE_VF" -fps_mode passthrough -start_number 0 "$OUTPUT/sheet-%04d.png"

sheet_count=0
for sheet in "$OUTPUT"/sheet-[0-9][0-9][0-9][0-9].png; do
  [[ -e "$sheet" ]] || continue
  idx=$((10#$(basename "$sheet" .png | sed 's/^sheet-//')))
  first=$((idx * 9))
  last=$((first + 8 < frame_count - 1 ? first + 8 : frame_count - 1))
  mv "$sheet" "$OUTPUT/$(printf 'sheet-%04d-%04d.png' "$first" "$last")"
  sheet_count=$((sheet_count + 1))
done

printf 'OUTPUT=%s\nFRAMES=%s\nSHEETS=%s\n' "$OUTPUT" "$frame_count" "$sheet_count"
