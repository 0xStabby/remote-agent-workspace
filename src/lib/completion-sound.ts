// Keep one context alive after a user gesture so background replies can chime.
let context: AudioContext | undefined;
export async function unlockCompletionSound() {
  try {
    context ??= new AudioContext();
    if (context.state === 'suspended') await context.resume();
    return context.state === 'running';
  } catch {
    return false;
  }
}
export async function playCompletionSound() {
  if (!context || context.state !== 'running') return false;
  const start = context.currentTime;
  for (const [offset, frequency] of [
    [0, 660],
    [0.16, 880],
  ]) {
    const tone = context.createOscillator(),
      volume = context.createGain();
    tone.type = 'sine';
    tone.frequency.value = frequency;
    volume.gain.setValueAtTime(0, start + offset);
    volume.gain.linearRampToValueAtTime(0.12, start + offset + 0.015);
    volume.gain.exponentialRampToValueAtTime(0.001, start + offset + 0.3);
    tone.connect(volume);
    volume.connect(context.destination);
    tone.onended = () => {
      tone.disconnect();
      volume.disconnect();
    };
    tone.start(start + offset);
    tone.stop(start + offset + 0.32);
  }
  return true;
}
