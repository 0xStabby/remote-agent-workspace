export function portraitSurface(
  width: number,
  height: number,
  left: number,
  top: number,
  angle: number,
  layoutWidth = width,
  layoutHeight = height,
) {
  const rotated = angle === 90 || angle === 270 || angle === -90;
  const logicalWidth = rotated ? layoutHeight : width,
    logicalHeight = rotated ? layoutWidth : height;
  const scale = rotated ? Math.min(1, width / logicalHeight, height / logicalWidth) : 1;
  const x = left + (width - (rotated ? logicalHeight : logicalWidth) * scale) / 2;
  const y = top + (height - (rotated ? logicalWidth : logicalHeight) * scale) / 2;
  const clockwise = angle === 270 || angle === -90;
  return {
    width: logicalWidth,
    height: logicalHeight,
    scale,
    angle: rotated ? (clockwise ? 90 : -90) : 0,
    transform: rotated
      ? clockwise
        ? `translate(${x + logicalHeight * scale}px,${y}px) rotate(90deg) scale(${scale})`
        : `translate(${x}px,${y + logicalWidth * scale}px) rotate(-90deg) scale(${scale})`
      : `translate(${x}px,${y}px)`,
  };
}

// A same-origin frame gives the rotated DOM its own portrait viewport, so CSS
// breakpoints, menus, dialogs and native pointer hit testing all agree.
export function mountPortraitSurface() {
  const installed =
    (navigator as Navigator & { standalone?: boolean }).standalone ||
    matchMedia('(display-mode: standalone)').matches;
  const phone = navigator.maxTouchPoints > 0 && Math.min(screen.width, screen.height) <= 600;
  if (window.parent !== window || !installed || !phone) return false;
  document.documentElement.classList.add('portrait-shell');
  const frame = document.createElement('iframe');
  frame.className = 'portraitSurface';
  frame.title = 'Remote Agent Workspace';
  frame.src = location.href;
  document.getElementById('root')!.append(frame);
  const viewport = window.visualViewport;
  let pending = 0;
  const update = () => {
    pending = 0;
    // Keep deliberate pinch zoom under browser control.
    if (viewport && viewport.scale !== 1) return;
    const width = viewport?.width || innerWidth,
      height = viewport?.height || innerHeight;
    const layoutWidth = document.documentElement.clientWidth,
      layoutHeight = document.documentElement.clientHeight;
    const angle =
      screen.orientation?.angle ?? (window as Window & { orientation?: number }).orientation ?? 0;
    const top = Math.max(0, Math.min(viewport?.offsetTop || 0, Math.max(0, layoutHeight - height)));
    const surface = portraitSurface(
      width,
      height,
      Math.max(0, viewport?.offsetLeft || 0),
      top,
      angle,
      layoutWidth,
      layoutHeight,
    );
    frame.style.width = surface.width + 'px';
    frame.style.height = surface.height + 'px';
    frame.style.transform = surface.transform;
    frame.dataset.rotation = String(surface.angle);
  };
  const schedule = () => {
    if (!pending) pending = requestAnimationFrame(update);
  };
  window.addEventListener('resize', schedule);
  window.addEventListener('orientationchange', schedule);
  window.addEventListener('pageshow', schedule);
  screen.orientation?.addEventListener('change', schedule);
  viewport?.addEventListener('resize', schedule);
  viewport?.addEventListener('scroll', schedule);
  update();
  return true;
}
