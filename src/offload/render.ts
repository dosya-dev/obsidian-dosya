// Shows private offload links as the attachment: Reading view through a markdown
// post-processor, Live Preview through a small CodeMirror 6 view plugin that adds the media
// after the link (the link itself stays as Obsidian draws it). Nothing is fetched until a link
// is on screen; any failure leaves the plain link, which still opens the file in dosya.
import { RangeSetBuilder } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, WidgetType, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import { editorLivePreviewField, type MarkdownPostProcessor } from "obsidian";
import { t } from "../i18n";
import { findOffloadLinks, parseOffloadLink } from "./links";
import { mediaKind, type UrlCache } from "./url-cache";

export interface RenderDeps {
	urls: UrlCache;
	appBase: () => string;
}

/** The media element for `name`, added to `host` once it has loaded; `onFail` runs on any error. */
function mountMedia(host: HTMLElement, fileId: string, name: string, urls: UrlCache, onLoad: () => void, onFail: () => void): boolean {
	const kind = mediaKind(name);
	if (kind === "file") return false;
	const el = document.createElement(kind);
	el.addClass("dosya-offload-media");
	if (kind === "img") (el as HTMLImageElement).alt = name;
	else (el as HTMLMediaElement).controls = true;
	if (kind !== "img") (el as HTMLMediaElement).preload = "metadata";
	const fail = () => {
		el.remove();
		onFail();
	};
	el.addEventListener("error", fail, { once: true });
	el.addEventListener(kind === "img" ? "load" : "loadedmetadata", () => onLoad(), { once: true });
	urls.get(fileId).then((url) => {
		(el as HTMLImageElement | HTMLMediaElement).src = url;
		host.appendChild(el);
	}, fail);
	return true;
}

/** Reading view: each offload link becomes the image, video or audio, or a "📎 name · Open in dosya" chip. */
export function offloadPostProcessor(d: RenderDeps): MarkdownPostProcessor {
	return (el) => {
		for (const a of Array.from(el.querySelectorAll<HTMLAnchorElement>("a.external-link, a[href]"))) {
			const hit = parseOffloadLink(a.getAttribute("href") ?? "", d.appBase());
			if (!hit) continue;
			const name = a.textContent ?? "";
			const host = document.createElement("span");
			host.addClass("dosya-offload");
			a.insertAdjacentElement("afterend", host);
			const media = mountMedia(host, hit.fileId, name, d.urls, () => { a.hide(); }, () => { host.remove(); a.show(); });
			if (!media) {
				host.remove();
				a.setText(`📎 ${name} · ${t("offloadOpenInDosya")}`);
				a.addClass("dosya-offload-chip");
			}
		}
	};
}

class MediaWidget extends WidgetType {
	constructor(readonly fileId: string, readonly name: string, private readonly urls: UrlCache) {
		super();
	}

	eq(other: MediaWidget): boolean {
		return other.fileId === this.fileId && other.name === this.name;
	}

	toDOM(): HTMLElement {
		const host = document.createElement("span");
		host.addClass("dosya-offload");
		host.addClass("dosya-offload-lp");
		// On failure the widget is just empty: the link next to it still opens dosya.
		mountMedia(host, this.fileId, this.name, this.urls, () => {}, () => host.empty());
		return host;
	}

	ignoreEvent(): boolean {
		return false;
	}
}

/** Live Preview: media after each offload link in the visible text (not in Source mode). */
export function offloadEditorExtension(d: RenderDeps) {
	const build = (view: EditorView): DecorationSet => {
		const b = new RangeSetBuilder<Decoration>();
		if (!view.state.field(editorLivePreviewField, false)) return b.finish();
		for (const { from, to } of view.visibleRanges) {
			const text = view.state.doc.sliceString(from, to);
			for (const m of findOffloadLinks(text, d.appBase())) {
				if (mediaKind(m.name) === "file") continue;
				b.add(from + m.to, from + m.to, Decoration.widget({ widget: new MediaWidget(m.fileId, m.name, d.urls), side: 1 }));
			}
		}
		return b.finish();
	};
	return ViewPlugin.fromClass(
		class {
			decorations: DecorationSet;
			constructor(view: EditorView) {
				this.decorations = build(view);
			}
			update(u: ViewUpdate): void {
				const modeChanged = u.startState.field(editorLivePreviewField, false) !== u.state.field(editorLivePreviewField, false);
				if (u.docChanged || u.viewportChanged || modeChanged) this.decorations = build(u.view);
			}
		},
		{ decorations: (v) => v.decorations },
	);
}
