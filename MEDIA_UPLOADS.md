# Video uploads

The browser sends authenticated uploads in 8 MiB chunks. My Uploads shows transfer progress and supports pause, resume, cancel, and retry; the server begins processing only after every chunk has arrived. Processing then runs in the background. Ready videos can be played; incomplete and failed items cannot. Interrupted transfers can be resumed after selecting the original file again. The Python processor retains the source, probes its streams, extracts supported text subtitle tracks to WebVTT, and builds an HLS package with H.264 video, alternate AAC audio renditions, and a generated cover image.

The generated media is stored under var/media/ by default. Set RECUE_MEDIA_DIR to use another storage directory. RECUE_MAX_UPLOAD_BYTES changes the video upload limit; the default is 5 GiB.

## Server requirements

On Windows, create the project environment with py -m venv .venv and install the Python dependencies with .venv/Scripts/python.exe -m pip install -r requirements.txt. The npm dev and preview commands use that local environment. The upload API uses python-multipart.

Install an FFmpeg distribution that includes both ffmpeg and ffprobe, and make both executables available in the server process PATH. Windows installs from the Gyan WinGet package are also discovered from the current user’s WinGet package folder. Restart the development server after installing FFmpeg. Video processing reports an actionable error if either program is missing.

Only text subtitle formats that FFmpeg can convert to WebVTT are displayed as selectable captions. Image-based subtitle streams such as PGS are reported as unsupported; they require OCR and are not converted to text. Subtitles burned into the picture cannot be extracted.

HLS.js handles playback and audio-track selection in browsers that support Media Source Extensions. Safari can use its native HLS player as a fallback. Browser support still depends on the device being able to decode H.264/AAC.

## Processing capacity

The API processes one video at a time by default. Set `RECUE_MEDIA_WORKERS` to the number of concurrent FFmpeg jobs the host can sustain. The queue runs inside one API process. Use one API process per media directory until a shared job scheduler is available. After a restart, opening My uploads or checking an upload's status requeues unfinished processing. Keep PostgreSQL and the media directory together when backing up or restoring a deployment.

The Docker Compose web service waits for `GET /api/ready` to report a working database connection and completed migrations.
