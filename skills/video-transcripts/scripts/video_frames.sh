#!/usr/bin/env bash

set -euo pipefail

usage() {
  cat <<'EOF'
Usage:
  video_frames.sh <video-path> --output DIR [--zoom START-END] [--fps N]

Writes DIR/metadata.json, one frame per second as DIR/frames/tSSSS.png
(t0012.png is the frame at 00:12), and contact sheets of nine frames as
DIR/sheet-SSSS-SSSS.png, named by the first and last second they show.

With --zoom START-END (seconds or MM:SS, e.g. 12-16 or 00:12-00:16), extracts
only that window at --fps N (default 4, max 10) into DIR/zoom-START-END/ plus
3x3 contact sheets without overwriting the 1fps frames.
EOF
}

if [[ "${1:-}" == "" || "${1:-}" == "--help" || "${1:-}" == "-h" ]]; then
  usage
  exit 0
fi

VIDEO="$1"
shift
OUTPUT=""
ZOOM=""
FPS=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --output)
      OUTPUT="${2:-}"
      shift 2
      ;;
    --zoom)
      ZOOM="${2:-}"
      shift 2
      ;;
    --fps)
      FPS="${2:-}"
      shift 2
      ;;
    *)
      echo "Unknown argument: $1" >&2
      usage >&2
      exit 1
      ;;
  esac
done

parse_seconds() {
  local raw="$1"
  if [[ "$raw" =~ ^([0-9]+):([0-9]{1,2})(\.[0-9]+)?$ ]]; then
    local mins=$((10#${BASH_REMATCH[1]}))
    local secs=$((10#${BASH_REMATCH[2]}))
    printf '%s%s\n' "$((mins * 60 + secs))" "${BASH_REMATCH[3]}"
    return 0
  fi
  if [[ "$raw" =~ ^[0-9]+(\.[0-9]+)?$ ]]; then
    printf '%s\n' "$raw"
    return 0
  fi
  return 1
}

if [[ -z "$OUTPUT" ]]; then
  usage >&2
  exit 1
fi
if [[ ! -f "$VIDEO" ]]; then
  echo "Video not found: $VIDEO" >&2
  exit 1
fi
for command_name in ffmpeg ffprobe; do
  command -v "$command_name" >/dev/null 2>&1 || {
    echo "video_frames.sh requires $command_name." >&2
    exit 1
  }
done

mkdir -p "$OUTPUT"
OUTPUT="$(cd "$OUTPUT" && pwd -P)"

if [[ -n "$ZOOM" ]]; then
  if [[ ! "$ZOOM" =~ ^([^-]+)-([^-]+)$ ]]; then
    echo "Invalid --zoom range (expected START-END, e.g. 12-16 or 00:12-00:16): $ZOOM" >&2
    exit 1
  fi
  zoom_start="$(parse_seconds "${BASH_REMATCH[1]}")" || {
    echo "Invalid --zoom start time: ${BASH_REMATCH[1]}" >&2
    exit 1
  }
  zoom_end="$(parse_seconds "${BASH_REMATCH[2]}")" || {
    echo "Invalid --zoom end time: ${BASH_REMATCH[2]}" >&2
    exit 1
  }
  zoom_fps="${FPS:-4}"
  if [[ ! "$zoom_fps" =~ ^[1-9]$|^10$ ]]; then
    echo "Invalid --fps (expected integer 1..10): $zoom_fps" >&2
    exit 1
  fi
  zoom_dur="$(awk -v s="$zoom_start" -v e="$zoom_end" 'BEGIN { d = e - s; if (d <= 0) exit 1; printf "%.3f", d }')" || {
    echo "Invalid --zoom range (end must be greater than start): $ZOOM" >&2
    exit 1
  }
  zoom_slug="zoom-$(printf '%s-%s' "$zoom_start" "$zoom_end" | tr ':.' '__')-${zoom_fps}fps"
  zoom_dir="$OUTPUT/$zoom_slug"
  mkdir -p "$zoom_dir"
  rm -f "$zoom_dir"/z*.png "$OUTPUT/${zoom_slug}-sheet-"*.png

  ffmpeg -hide_banner -loglevel error -y -ss "$zoom_start" -t "$zoom_dur" -i "$VIDEO" \
    -vf "fps=${zoom_fps},scale='if(gt(iw,ih),min(1568,iw),-2)':'if(gt(iw,ih),-2,min(1568,ih))'" \
    -start_number 0 "$zoom_dir/z%04d.png"

  zoom_count="$(find "$zoom_dir" -name 'z*.png' | wc -l | tr -d ' ')"
  if [[ "$zoom_count" -gt 0 ]]; then
    ffmpeg -hide_banner -loglevel error -y -framerate "$zoom_fps" -start_number 0 \
      -i "$zoom_dir/z%04d.png" \
      -vf "scale=480:480:force_original_aspect_ratio=decrease,tile=3x3:padding=6:margin=6:color=white" \
      -fps_mode passthrough -start_number 0 "$OUTPUT/${zoom_slug}-sheet-%04d.png"
  fi
  zoom_sheets="$(find "$OUTPUT" -maxdepth 1 -name "${zoom_slug}-sheet-*.png" | wc -l | tr -d ' ')"
  echo "OUTPUT=$OUTPUT"
  echo "ZOOM_DIR=$zoom_dir"
  echo "ZOOM_FRAMES=$zoom_count"
  echo "ZOOM_SHEETS=$zoom_sheets"
  exit 0
fi

mkdir -p "$OUTPUT/frames"
rm -f "$OUTPUT"/frames/t*.png "$OUTPUT"/sheet-*.png

ffprobe -v error -show_format -show_streams -of json "$VIDEO" > "$OUTPUT/metadata.json"
# A recording's video track can run past the length its container plays.
# A streamed recording, such as a browser's WebM, stores no length.
duration="$(ffprobe -v error -show_entries format=duration -of csv=p=0 "$VIDEO")"
length_limit=()
if [[ "$duration" =~ ^[0-9]+(\.[0-9]+)?$ ]]; then
  length_limit=(-t "$duration")
fi

ffmpeg -hide_banner -loglevel error -y -i "$VIDEO" ${length_limit[@]+"${length_limit[@]}"} \
  -vf "fps=1,scale='if(gt(iw,ih),min(1568,iw),-2)':'if(gt(iw,ih),-2,min(1568,ih))'" \
  -start_number 0 "$OUTPUT/frames/t%04d.png"

frame_count="$(find "$OUTPUT/frames" -name 't*.png' | wc -l | tr -d ' ')"

ffmpeg -hide_banner -loglevel error -y -framerate 1 -start_number 0 \
  -i "$OUTPUT/frames/t%04d.png" \
  -vf "scale=480:480:force_original_aspect_ratio=decrease,tile=3x3:padding=6:margin=6:color=white" \
  -fps_mode passthrough -start_number 0 "$OUTPUT/sheet-%04d.png"

sheet_count=0
for sheet in "$OUTPUT"/sheet-[0-9][0-9][0-9][0-9].png; do
  [[ -e "$sheet" ]] || continue
  index="$(basename "$sheet" .png)"
  index=$((10#${index#sheet-}))
  first=$((index * 9))
  last=$((first + 8 < frame_count - 1 ? first + 8 : frame_count - 1))
  mv "$sheet" "$OUTPUT/$(printf 'sheet-%04d-%04d.png' "$first" "$last")"
  sheet_count=$((sheet_count + 1))
done

echo "OUTPUT=$OUTPUT"
echo "FRAMES=$frame_count"
echo "SHEETS=$sheet_count"
