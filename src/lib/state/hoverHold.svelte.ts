/** 修飾キーだけ（Ctrl+クリックの Ctrl など）では並べ直さない */
const MODIFIERS = new Set(["Control", "Shift", "Alt", "Meta"]);

/**
 * 一覧の並びを止めるかを決める（クリックしようとした行が、裏の変化で並べ替わって動かないように）。
 *
 * 止めるのは、ポインターが一覧の上にある間（重なったメニューや確認の上でも、その下が一覧なら上にあるとみなす）と、
 * 右クリックメニューや確認を開いている間（閉じてすぐ押す行が、開いたときの位置にあるように）。ウィンドウのフォーカスが
 * 外れたとき、ポインターがウィンドウの外に出たとき、キーを打ったとき（ポインターを置いたままターミナルで作業していると、
 * いつまでも並べ直さないため）は戻し、ポインターを動かしたら止め直す。DOM は扱わず、呼ぶ側が調べた結果を受け取る
 */
export class HoverHold {
  over = $state(false);
  focused = $state(true);
  typing = $state(false);

  /** overlay: 右クリックメニューや確認を開いているか */
  constructor(private readonly overlay: () => boolean = () => false) {}

  get held(): boolean {
    return (this.over && this.focused && !this.typing) || this.overlay();
  }

  /** 一覧が出たとき。ポインターを動かすまで pointer のイベントは起きないので、今の位置とフォーカスを受け取る */
  start(over: boolean, focused: boolean) {
    this.over = over;
    this.focused = focused;
  }

  /**
   * ポインターが動いた。inList は一覧の中の要素の上か。underPointer は、一覧がポインターの下にあるか
   * （重なったメニューや確認の下でも。調べるのに手間がかかるので、一覧の上にいたときだけ呼ぶ）
   */
  pointerMove(inList: boolean, underPointer: () => boolean) {
    this.typing = false;
    if (inList) this.over = true;
    else if (this.over) this.over = underPointer();
  }

  /** ポインターがウィンドウの外に出た */
  pointerLeftWindow() {
    this.over = false;
  }

  blur() {
    this.focused = false;
  }

  focus() {
    this.focused = true;
  }

  /** キーを打った。これで並べ直すことになったら true（同じキーで行を移る処理より先に戻すため） */
  key(key: string): boolean {
    if (MODIFIERS.has(key)) return false;
    this.typing = true;
    return !this.held;
  }
}
