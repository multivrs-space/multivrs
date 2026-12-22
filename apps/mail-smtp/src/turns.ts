/** Lets so many through at once; the rest wait in line, for a while. */
export class Turns {
  private free: number;
  private readonly line: (() => void)[] = [];

  constructor(
    size: number,
    private readonly patience: number,
  ) {
    this.free = size;
  }

  /** True once it's their turn, which `done` ends; false when it took too long. */
  async take(gone: Promise<unknown>): Promise<boolean> {
    if (this.free > 0) {
      this.free--;
      return true;
    }
    return new Promise((answer) => {
      const start = () => {
        clearTimeout(timer);
        answer(true);
      };
      const leave = () => {
        const place = this.line.indexOf(start);
        if (place < 0) return;
        this.line.splice(place, 1);
        clearTimeout(timer);
        answer(false);
      };
      const timer = setTimeout(leave, this.patience);
      this.line.push(start);
      void gone.then(leave);
    });
  }

  done() {
    const next = this.line.shift();
    if (next) next();
    else this.free++;
  }
}
