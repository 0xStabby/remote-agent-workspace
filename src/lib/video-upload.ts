export type VideoAttachment = { id: string; name: string; duration: number; hasAudio: boolean };
export function isVideo(file: File) {
  return file.type.startsWith('video/') || /\.(mov|mp4|m4v|webm)$/i.test(file.name);
}
export function uploadVideo(
  file: File,
  host: string,
  threadId: string,
  progress: (text: string) => void,
): Promise<VideoAttachment> {
  if (!file.size || file.size > 512 * 1024 * 1024)
    return Promise.reject(Error('Videos must be nonempty and 512 MB or less.'));
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open(
      'POST',
      '/api/videos?' + new URLSearchParams({ host, threadId, name: file.name.slice(0, 200) }),
    );
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    xhr.timeout = 15 * 60 * 1000;
    xhr.upload.onprogress = (e) =>
      progress(
        e.lengthComputable && e.loaded < e.total
          ? `Uploading video… ${Math.round((100 * e.loaded) / e.total)}%`
          : 'Preparing video for review…',
      );
    xhr.onerror = () =>
      reject(Error('Video upload connection lost. Check the connection before trying again.'));
    xhr.ontimeout = () =>
      reject(Error('Video processing timed out. The server may still be finishing the upload.'));
    xhr.onload = () => {
      try {
        const data = JSON.parse(xhr.responseText);
        if (xhr.status < 200 || xhr.status >= 300) throw Error(data.error || 'Video upload failed');
        resolve(data);
      } catch (e) {
        reject(e);
      }
    };
    progress('Uploading video…');
    xhr.send(file);
  });
}
