// The drag puzzle Tencent draws in a frame of its own, as J&T Express Malaysia's tracker opens it. Both functions
// run inside that frame and need nothing from outside; its pictures stay there. The gap itself is found by
// `locateJtSlider`, as in J&T Express Brazil's puzzle.

/** Where the puzzle's piece and knob stand, and what makes it this puzzle and not a refreshed one. */
export function readFramedDragState() {
  const image = e => getComputedStyle(e).backgroundImage.match(/^url\(["']?(.*?)["']?\)$/)?.[1];
  const rect = e => { const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; };
  const bg = document.querySelector('#slideBg'), items = [...document.querySelectorAll('.tc-fg-item')];
  const knob = items.find(e => e.classList.contains('tc-slider-normal'));
  // The piece and the track are drawn from one picture: the piece is square, the track as wide as the puzzle.
  const drawn = items.filter(e => e !== knob && image(e)).map(e => [e, rect(e)]);
  const piece = drawn.filter(([, r]) => Math.abs(r.width - r.height) < 6), track = drawn.filter(([, r]) => r.width > 3 * r.height);
  if (!bg || !image(bg) || !knob || piece.length !== 1 || track.length !== 1) return null;
  const parts = { background: bg, piece: piece[0][0], knob, track: track[0][0] };
  const at = {};
  for (const [name, element] of Object.entries(parts)) {
    at[name] = rect(element);
    if (at[name].width <= 0 || at[name].height <= 0) return null;
    for (let e = element; e; e = e.parentElement) {
      const style = getComputedStyle(e);
      if (style.display === 'none' || style.visibility !== 'visible' || Number(style.opacity) < .99) return null;
    }
  }
  const sprite = getComputedStyle(parts.piece);
  const pictures = { background: image(bg), sprite: image(parts.piece),
    size: sprite.backgroundSize.split(' ').map(parseFloat), position: sprite.backgroundPosition.split(' ').map(parseFloat) };
  // A held drag moves the piece and the knob sideways and nothing else.
  return { at, pictures, generation: JSON.stringify([pictures, at.background, at.track, at.piece.y, at.piece.width, at.knob.y, at.knob.width]) };
}

/** The puzzle's picture and piece at the picture's own size, or null while it is not whole. */
export async function readFramedSlider() {
  const state = readFramedDragState();
  if (!state) return null;
  const { at, pictures } = state, { size, position } = pictures;
  if (size.length !== 2 || position.length !== 2 || [...size, ...position].some(x => !Number.isFinite(x))) return null;
  const [background, sprite] = await Promise.all([pictures.background, pictures.sprite].map(async address => {
    const url = new URL(address);
    if (url.protocol !== 'https:' || !/^(?:[a-z0-9-]+\.)*captcha\.(?:qcloud|gtimg)\.com$/.test(url.hostname)) return null;
    const picture = new Image(); picture.crossOrigin = 'anonymous'; picture.src = url.href;
    await picture.decode(); return picture;
  }));
  if (!background || !sprite || background.width < 100 || background.width > 1024 || background.height > 800
    || sprite.width > 2048 || sprite.height > 2048) return null;
  const scale = background.width / at.background.width, drawn = sprite.width / size[0];
  const crop = [-position[0], -position[1], at.piece.width, at.piece.height].map(x => x * drawn);
  if (crop[0] < -1 || crop[1] < -1 || crop[0] + crop[2] > sprite.width + 1 || crop[1] + crop[3] > sprite.height + 1) return null;
  const pixels = (width, height, draw) => {
    const canvas = document.createElement('canvas'); canvas.width = width; canvas.height = height;
    const context = canvas.getContext('2d'); draw(context);
    return { width, height, data: context.getImageData(0, 0, width, height).data };
  };
  const width = Math.round(at.piece.width * scale), height = Math.round(at.piece.height * scale);
  if (width < 20 || height < 20 || width > 200 || height > 200) return null;
  const challenge = { generation: state.generation,
    background: pixels(background.width, background.height, context => context.drawImage(background, 0, 0)),
    piece: pixels(width, height, context => context.drawImage(sprite, ...crop, 0, 0, width, height)),
    geometry: { scale, startX: (at.piece.x - at.background.x) * scale, expectedY: (at.piece.y - at.background.y) * scale, ...at } };
  // Decoding takes a moment: a puzzle refreshed meanwhile is read again.
  return readFramedDragState()?.generation === state.generation ? challenge : null;
}
