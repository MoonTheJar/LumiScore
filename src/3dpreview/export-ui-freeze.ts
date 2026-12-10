interface HiddenNode {
	el: HTMLElement;
	hidden: boolean;
	inlineDisplay: string;
}

/**
 * 导出弹窗/预览期间冻结场景悬浮 UI。
 * 同时保存 inline display：部分辅助层的 display 规则会覆盖 UA 的 [hidden]，
 * 仅设置 hidden 并不足以让它们从画布上消失。
 */
export class ExportUiFreeze {
	private saved: HiddenNode[] = [];
	private active = false;

	enter(): void {
		if (this.active) return;
		this.active = true;
		this.saved = [];
		const selectors = [
			".sh-float",
			".sh-mini-player",
			".sp-fps-dock",
			".fps-float",
			".aspect-overlay",
			".center-guide-overlay",
			"#hint",
			".gpu-overlay",
			".lumi-runtime-notice",
		];
		const nodes = document.querySelectorAll<HTMLElement>(selectors.join(","));
		for (const el of nodes) {
			// 导出弹窗自身和它的预览灯箱不属于场景浮层。
			if (el.closest(".sh-modal")) continue;
			this.saved.push({ el, hidden: el.hidden, inlineDisplay: el.style.display });
			el.hidden = true;
			el.style.display = "none";
		}
		document.documentElement.dataset.exportUiFrozen = "1";
	}

	leave(): void {
		if (!this.active) return;
		for (const item of this.saved) {
			// 若浮层在冻结期间被用户/其他逻辑移除，不再持有已分离节点做无意义写入。
			if (item.el.isConnected) {
				item.el.hidden = item.hidden;
				item.el.style.display = item.inlineDisplay;
			}
		}
		this.saved = [];
		this.active = false;
		delete document.documentElement.dataset.exportUiFrozen;
	}
}
