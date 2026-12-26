/** Where an element is, in its page's own coordinates. */
export interface Box { x: number; y: number; width: number; height: number }

/** What a US keyboard's key is called, and the code Windows gives it, for the letters, digits and signs typed here. */
function keyOf(letter: string): { code?: string; windowsVirtualKeyCode?: number } {
  if (/^[a-z]$/i.test(letter)) return { code: `Key${letter.toUpperCase()}`, windowsVirtualKeyCode: letter.toUpperCase().charCodeAt(0) };
  if (/^\d$/.test(letter)) return { code: `Digit${letter}`, windowsVirtualKeyCode: letter.charCodeAt(0) };
  if (letter === ' ') return { code: 'Space', windowsVirtualKeyCode: 32 };
  return letter === '-' ? { code: 'Minus', windowsVirtualKeyCode: 189 } : {};
}

/** Trusted pointer and keyboard input of one page, reached over the DevTools protocol and timed as a hand's. */
export class DevToolsHand {
  #pointer = { x: 200 + Math.random() * 500, y: 80 + Math.random() * 200 };

  /** `send` sends a command to the page; `pause` waits within the visit's time. */
  constructor(private readonly send: (method: string, params: Record<string, unknown>) => Promise<unknown>,
    private readonly pause: (ms: number) => Promise<void>) {}

  /** Moves the pointer along a bent path, slow at both ends, as a hand moves it. */
  async #move(to: { x: number; y: number }, ms: number): Promise<void> {
    const from = this.#pointer, steps = 18 + Math.floor(Math.random() * 10), bend = (Math.random() - 0.5) * 120;
    for (let step = 1; step <= steps; step += 1) {
      const t = step / steps, ease = t * t * (3 - 2 * t), arc = Math.sin(Math.PI * t) * bend;
      this.#pointer = { x: from.x + (to.x - from.x) * ease + arc * 0.3, y: from.y + (to.y - from.y) * ease + arc };
      await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: this.#pointer.x, y: this.#pointer.y, button: 'none', buttons: 0 });
      await this.pause(ms / steps * (0.6 + Math.random() * 0.8));
    }
    this.#pointer = { ...to };
  }

  /** Moves to a point near the middle of `target`, presses and lets go. */
  async click(target: Box, spread = 0.3): Promise<void> {
    const to = { x: target.x + target.width * (0.5 + (Math.random() - 0.5) * spread), y: target.y + target.height * (0.5 + (Math.random() - 0.5) * spread) };
    await this.#move(to, 500 + Math.random() * 500);
    await this.pause(80 + Math.random() * 160);
    await this.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: to.x, y: to.y, button: 'left', buttons: 1, clickCount: 1 });
    await this.pause(50 + Math.random() * 70);
    await this.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: to.x, y: to.y, button: 'left', buttons: 0, clickCount: 1 });
  }

  /** Types into the element that has the focus. */
  async type(text: string): Promise<void> {
    for (const letter of text) {
      const key = keyOf(letter);
      await this.send('Input.dispatchKeyEvent', { type: 'keyDown', text: letter, key: letter, unmodifiedText: letter, ...key });
      await this.send('Input.dispatchKeyEvent', { type: 'keyUp', key: letter, ...key });
      await this.pause(60 + Math.random() * 110);
    }
  }

  /** Presses Enter, which sends the form of a focused field. */
  async enter(): Promise<void> {
    const key = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 };
    await this.send('Input.dispatchKeyEvent', { type: 'keyDown', text: '\r', unmodifiedText: '\r', ...key });
    await this.send('Input.dispatchKeyEvent', { type: 'keyUp', ...key });
  }
}
