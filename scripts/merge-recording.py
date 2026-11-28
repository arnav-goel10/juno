#!/usr/bin/env python3
"""Merge Juno's recorded voice (~/.juno/recordings/juno-<ms>.webm) into a macOS screen recording.

Usage: python3 scripts/merge-recording.py "<Screen Recording ... .mov>"
Writes "<name> (with Juno).mp4" next to the video. The start time comes from the macOS file name
("Screen Recording 2026-11-28 at 8.48.40 PM"), so keep the original name.
"""
import datetime
import glob
import json
import os
import re
import subprocess
import sys

video = sys.argv[1]
m = re.search(r"(\d{4}-\d{2}-\d{2}) at (\d{1,2})\.(\d{2})\.(\d{2})\W*(AM|PM)", os.path.basename(video))
if not m:
    sys.exit("Can't read the start time from the file name.")
day, hh, mm, ss, ampm = m.groups()
h = int(hh) % 12 + (12 if ampm == "PM" else 0)
start = datetime.datetime.strptime(f"{day} {h}:{mm}:{ss}", "%Y-%m-%d %H:%M:%S").timestamp()
dur = float(subprocess.check_output(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", video]).decode().strip())
has_audio = bool(subprocess.check_output(["ffprobe", "-v", "error", "-select_streams", "a", "-show_entries", "stream=index", "-of", "csv=p=0", video]).decode().strip())

clips = []
for f in sorted(glob.glob(os.path.expanduser("~/.juno/recordings/juno-*.webm"))):
    t0 = int(re.search(r"juno-(\d+)\.webm", f).group(1)) / 1000.0
    if t0 < start + dur and t0 > start - 3600:
        clips.append((f, t0 - start))
if not clips:
    sys.exit("No Juno voice recordings overlap this video.")

cmd = ["ffmpeg", "-y", "-v", "error", "-i", video]
filters, labels = [], []
for i, (f, off) in enumerate(clips, start=1):
    cmd += ["-i", f]
    if off >= 0:
        filters.append(f"[{i}:a]adelay={int(off * 1000)}|{int(off * 1000)},volume=1.0[j{i}]")
    else:
        filters.append(f"[{i}:a]atrim=start={-off},asetpts=PTS-STARTPTS[j{i}]")
    labels.append(f"[j{i}]")
if has_audio:
    labels.append("[0:a]")
filters.append("".join(labels) + f"amix=inputs={len(labels)}:normalize=0:duration=longest,atrim=0:{dur}[a]")
out = os.path.splitext(video)[0] + " (with Juno).mp4"
cmd += ["-filter_complex", ";".join(filters), "-map", "0:v", "-map", "[a]", "-c:v", "copy", "-c:a", "aac", "-b:a", "192k", "-shortest", out]
subprocess.run(cmd, check=True)
print(json.dumps({"out": out, "clips": len(clips), "video_audio": has_audio}))
