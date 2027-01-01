const path = require("node:path");
const { CompositeDisposable, Disposable, Emitter, watchFile } = require("lumine");
const { checkSize } = require("./message");
const { openFile, saveFiles } = require("./attachments");
const { render, printMessage } = require("./render");
const { RemoteImages, imageFor } = require("./remote-images");

module.exports = class Preview {
  constructor(state, editor, create, reader) {
    this.reader = reader;
    this.create = create;
    this.filePath = state.filePath;
    this.plain = !!state.plain;
    this.headers = !!state.headers;
    this.pendingScroll = state.scrollTop || 0;
    this.lastScroll = this.pendingScroll;
    this.emitter = new Emitter();
    this.attachmentRows = new WeakMap();
    this.element = document.createElement("div");
    this.element.className = "eml-preview";
    this.element.dataset.emlMessage = "";
    // Keep the expensive message layout across tab changes. The article owns
    // focus so the pane root can be skipped entirely while it is inactive.
    this.element.setAttribute("data-retain-pane-layout", "");
    this.element.dataset.contextMenuBoundary = "";
    this.content = document.createElement("article");
    this.content.tabIndex = -1;
    this.content.setAttribute("aria-label", "Email message");
    this.element.focus = (options) => {
      if (this.destroyed || this.element.hasAttribute("data-pane-layout-inactive")) return;
      this.content.focus(options ?? { preventScroll: true });
    };
    this.header = document.createElement("header");
    this.header.className = "eml-head";
    this.header.dataset.emlHeader = "";
    this.header.tabIndex = -1;
    this.header.dataset.scrollbar = "auto";
    this.header.dataset.scrollbarKind = "panel";
    this.header.dataset.scrollbarLayout = "overlay";
    this.header.hidden = true;
    this.viewport = document.createElement("div");
    this.viewport.className = "eml-viewport";
    this.viewport.dataset.scrollbar = "auto";
    this.viewport.dataset.scrollbarKind = "document";
    this.viewport.dataset.scrollbarLayout = "overlay";
    this.content.append(this.header, this.viewport);
    this.element.append(this.content);
    this.viewport.textContent = "Reading message…";
    this.bodyNavigation = lumine.scrollbars.bindNavigation(this.element, {
      viewport: this.viewport,
      wheel: true,
    });
    this.headerNavigation = lumine.scrollbars.bindNavigation(this.header, { wheel: true });
    const remember = () => this.scrollPosition();
    this.viewport.addEventListener("scroll", remember, { passive: true });
    this.subscriptions = new CompositeDisposable(
      this.bodyNavigation,
      this.headerNavigation,
      new Disposable(() => this.viewport.removeEventListener("scroll", remember)),
      lumine.workspace.onDidAddTextEditor(({ textEditor }) => {
        if (!this.editor && textEditor.getPath() === this.filePath) this.observe(textEditor);
      }),
    );
    this.observe(editor ?? lumine.workspace.getTextEditorForPath(this.filePath));
  }

  getElement() {
    return this.element;
  }
  getPath() {
    return this.filePath;
  }
  getURI() {
    return this.filePath;
  }
  getTitle() {
    return path.basename(this.filePath);
  }
  getIconName() {
    return "mail";
  }
  getFileState() {
    return this.removed ? "removed" : "unmodified";
  }

  isDestroyed() {
    return !!this.destroyed;
  }
  getAllowedLocations() {
    return ["center"];
  }
  getMetadata({ signal } = {}) {
    signal?.throwIfAborted();
    if (!this.message) return [];
    return [
      {
        id: "eml",
        title: "Message",
        rows: [
          { id: "subject", label: "Subject", value: this.message.headers.get("subject") || null },
          { id: "attachments", label: "Attachments", value: this.message.attachments.length },
          {
            id: "size",
            label: "Attachment size",
            format: "bytes",
            value: this.message.attachments.reduce((sum, f) => sum + f.content.length, 0),
          },
        ],
      },
    ];
  }
  onDidChangeMetadata(cb) {
    return this.emitter.on("metadata", cb);
  }
  onDidChangeFileState(cb) {
    return this.emitter.on("file-state", cb);
  }
  onDidChangeTitle(cb) {
    return this.emitter.on("title", cb);
  }
  onDidChangePath(cb) {
    return this.emitter.on("path", cb);
  }
  onDidChangeURI(cb) {
    return this.emitter.on("uri", cb);
  }
  onDidDestroy(cb) {
    return this.emitter.on("destroy", cb);
  }
  focus() {
    this.element.focus();
  }
  serialize() {
    return {
      deserializer: "EmlPreview",
      filePath: this.filePath,
      plain: this.plain,
      headers: this.headers,
      scrollTop: this.scrollPosition(),
    };
  }
  copy({ signal } = {}) {
    signal?.throwIfAborted();
    return this.create(this.serialize(), this.editor);
  }
  prepareWindowChange() {
    return this.serialize();
  }
  didChangeWindow({ state }) {
    this.restoreScroll(state.scrollTop);
  }
  cancelWindowChange({ state }) {
    this.restoreScroll(state.scrollTop);
  }
  didAttachToWindow() {
    this.restoreScroll(this.pendingScroll);
  }
  scrollPosition() {
    if (this.pendingScroll != null) return this.pendingScroll;
    if (this.element.hasAttribute("data-pane-layout-inactive")) return this.lastScroll;
    // Chromium reports zero on an inactive tab. A file refresh or a
    // workspace snapshot must preserve the offset of its last visible frame.
    const top = this.viewport.scrollTop;
    if (top || this.viewport.clientHeight) this.lastScroll = top;
    return this.lastScroll;
  }
  restoreScroll(top) {
    if (top == null || this.destroyed) return;
    this.pendingScroll = top;
    this.resize?.disconnect();
    this.resize = null;
    const restore = () => {
      if (
        !this.message ||
        this.element.hasAttribute("data-pane-layout-inactive") ||
        !this.viewport.clientHeight
      )
        return false;
      this.bodyNavigation.interrupt();
      this.viewport.scrollTop = top;
      this.lastScroll = this.viewport.scrollTop;
      this.pendingScroll = null;
      this.resize?.disconnect();
      this.resize = null;
      return true;
    };
    if (restore()) return;
    const observer = new this.element.ownerDocument.defaultView.ResizeObserver(() => {
      if (!this.destroyed && observer === this.resize) restore();
    });
    this.resize = observer;
    observer.observe(this.viewport);
  }
  setPath(filePath) {
    if (!filePath || filePath === this.filePath) return;
    this.filePath = filePath;
    this.emitter.emit("path", filePath);
    this.emitter.emit("uri", filePath);
    this.emitter.emit("title");
    this.observe(this.editor?.getPath() === filePath ? this.editor : null);
  }
  observe(editor) {
    this.source?.dispose();
    this.source = new CompositeDisposable();
    this.editor = editor;
    this.fileReady = null;
    const reload = () => this.reload();
    if (editor) {
      const buffer = editor.getBuffer();
      this.source.add(
        buffer.onDidStopChanging(reload),
        buffer.onDidSave(reload),
        buffer.onDidReload(reload),
        editor.onDidChangePath(() => this.setPath(editor.getPath())),
        editor.onDidDestroy(() => {
          const other = lumine.workspace
            .getTextEditorsForBuffer(buffer)
            .find((item) => item !== editor && !item.isDestroyed());
          this.observe(other);
        }),
      );
    } else {
      const file = watchFile(this.filePath);
      this.source.add(
        file,
        file.onDidChange(reload),
        file.onDidInvalidate(reload),
        file.onDidError((error) => this.report(error)),
      );
      // The first read must follow watcher startup or an immediate edit can
      // be missed. Watch errors are reported above and still allow a read.
      this.fileReady = file.ready.catch(() => {});
    }
    this.reload();
  }
  reload() {
    if (this.destroyed) return;
    this.request?.abort();
    this.request = new AbortController();
    this.ready = this.load(this.request.signal);
  }
  async getMessageSource({ signal } = {}) {
    const editor = this.editor;
    const filePath = this.filePath;
    const revision = editor?.getBuffer().getTextRevision();
    const lifetime = this.request.signal;
    const isCurrent = () =>
      !this.destroyed &&
      !lifetime.aborted &&
      this.editor === editor &&
      editor?.getBuffer().getTextRevision() === revision &&
      this.filePath === filePath;
    if (!isCurrent()) return null;
    signal?.throwIfAborted();
    let source;
    if (editor && editor.getFileState() !== "unmodified") {
      checkSize(editor.getBuffer().getLength());
      source = editor.getText();
    } else {
      const readSignal = signal ? AbortSignal.any([signal, lifetime]) : lifetime;
      const chunks = [];
      let size = 0;
      for await (const chunk of require("node:fs").createReadStream(filePath, {
        signal: readSignal,
      })) {
        size += chunk.length;
        checkSize(size);
        chunks.push(chunk);
      }
      source = Buffer.concat(chunks);
    }
    return isCurrent() ? { filePath, source, editor: editor ?? null, isCurrent } : null;
  }
  async load(signal) {
    this.element.setAttribute("aria-busy", "true");
    // The source can change before onDidStopChanging starts the next read.
    // Neither a late success nor a late disk error owns the newer revision.
    const source = this.editor;
    const revision = source?.getBuffer().getTextRevision();
    const current = () =>
      !signal.aborted &&
      !this.reader.disposed &&
      source === this.editor &&
      !source?.isDestroyed() &&
      revision === source?.getBuffer().getTextRevision();
    let removed = false;
    try {
      if (this.fileReady) await this.fileReady;
      if (!current()) return;
      let text;
      if (this.editor && this.editor.getFileState() !== "unmodified") {
        checkSize(this.editor.getBuffer().getLength());
        text = this.editor.getText();
      }
      const message = await this.reader.read({ filePath: this.filePath, text, signal });
      if (!current()) return;
      this.message = message;
      this.remoteImages = new RemoteImages(signal);
      this.paint();
    } catch (error) {
      if (!current()) return;
      this.message = null;
      this.remoteImages = null;
      this.attachmentIcons?.dispose();
      removed = error.code === "ENOENT";
      this.header.hidden = true;
      this.header.replaceChildren();
      this.viewport.textContent = removed
        ? "Message file unavailable."
        : "Unable to read message. " + error.message;
    } finally {
      if (!signal.aborted) this.element.removeAttribute("aria-busy");
      if (current()) {
        if (!this.message) this.emitter.emit("outline");
        if (this.removed !== removed) {
          this.removed = removed;
          this.emitter.emit("file-state", this.getFileState());
        }
        this.emitter.emit("metadata");
        lumine.commands.invalidateAvailability();
      }
    }
  }
  paint() {
    const top = this.scrollPosition();
    this.headerNavigation.interrupt();
    this.attachmentIcons?.dispose();
    this.attachmentIcons = new CompositeDisposable();
    render(this);
    this.restoreScroll(top);
    this.emitter.emit("outline");
  }
  hasAlternatives() {
    return Boolean(this.message?.html && this.message?.text);
  }
  toggleText() {
    if (!this.hasAlternatives()) return;
    this.plain = !this.plain;
    this.paint();
    this.focus();
  }
  toggleHeaders() {
    if (!this.message?.raw) return;
    this.headerNavigation.interrupt();
    this.headers = !this.headers;
    const raw = this.header.querySelector(".eml-raw");
    raw.hidden = !this.headers;
    this.header.scrollTop = 0;
  }
  openSource() {
    const pane = lumine.workspace.paneForItem(this);
    if (pane)
      return lumine.workspace.open(this.filePath, {
        pane,
        opener: "text-editor",
        searchAllPanes: true,
      });
  }
  async visit(url) {
    const host = lumine.workspace.getWindowForElement(this.element);
    if (!host) return;
    const result = await host.confirm({
      message: "Open this external link?",
      detail: url,
      buttons: ["Cancel", "Open"],
    });
    if (result === 1 && !this.destroyed) await lumine.shell.openExternal(url);
  }
  attachmentFor(target) {
    const row = target?.closest?.(".eml-file");
    if (row && this.header.contains(row)) return this.attachmentRows.get(row);
  }
  imageFor(target) {
    if (this.viewport.contains(target)) return imageFor(target);
  }
  async openInImageEditor(target, provider) {
    const image = this.imageFor(target);
    const pane = lumine.workspace.paneForItem(this);
    if (!provider || !image || !pane) return;
    const activation = lumine.workspace.capturePaneActivation(pane.getContainer().getActivePane());
    const signal = AbortSignal.any([this.request.signal, provider.controller.signal]);
    try {
      return await provider.service.openFromDataUrl(image.dataUrl, image.name, {
        pane,
        activation,
        signal,
      });
    } finally {
      activation.dispose();
    }
  }
  async copyImage(target) {
    const image = this.imageFor(target);
    if (!image) return;
    const { signal } = this.request;
    const current = () => !signal.aborted && this.imageFor(target) === image;
    await target.decode();
    if (!current()) return;
    // The clipboard bridge takes PNG bytes, including for JPEG, GIF and WebP.
    const canvas = target.ownerDocument.createElement("canvas");
    canvas.width = target.naturalWidth;
    canvas.height = target.naturalHeight;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Cannot prepare the image for copying.");
    context.drawImage(target, 0, 0);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
    if (!current()) return;
    if (!blob) throw new Error("Cannot encode the image for copying.");
    const png = Buffer.from(await blob.arrayBuffer());
    if (current()) await lumine.clipboard.writeImage(png);
  }
  saveAttachments(file) {
    const host = lumine.workspace.getWindowForElement(this.element);
    if (host && this.message)
      return saveFiles(host, {
        directory: path.dirname(this.getPath()),
        message: this.message,
        signal: this.request.signal,
        file,
      });
  }
  openAttachment(file) {
    const pane = lumine.workspace.paneForItem(this);
    if (pane) return openFile(file, pane, this.request.signal);
  }
  print() {
    if (this.message) return printMessage(this);
  }
  selectionRegion(target) {
    if (this.header.contains(target)) return this.header;
    if (this.viewport.contains(target)) return this.viewport;
    return this.content;
  }
  selectedText(target) {
    const selection = this.element.ownerDocument.getSelection();
    if (
      !selection ||
      selection.isCollapsed ||
      !this.content.contains(selection.anchorNode) ||
      !this.content.contains(selection.focusNode) ||
      !selection.getRangeAt(0).intersectsNode(this.selectionRegion(target))
    )
      return "";
    return selection.toString();
  }
  selectAll(event) {
    event.stopPropagation();
    const selection = this.element.ownerDocument.getSelection();
    selection.selectAllChildren(this.selectionRegion(event.target));
  }
  copySelection(event) {
    const text = this.selectedText(event.target);
    if (!text) return;
    event.stopPropagation();
    lumine.clipboard.write(text);
  }
  report(error) {
    if (!this.destroyed && error.name !== "AbortError")
      lumine.notifications.addError("EML Preview", { detail: error.message });
  }
  async run(action) {
    if (this.destroyed) return;
    try {
      return await action();
    } catch (error) {
      this.report(error);
    }
  }
  close() {
    const pane = lumine.workspace.paneForItem(this);
    if (pane) return pane.destroyItem(this);
    this.destroy();
  }
  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.request.abort();
    this.resize?.disconnect();
    this.source.dispose();
    this.attachmentIcons?.dispose();
    this.subscriptions.dispose();
    this.message = null;
    this.remoteImages = null;
    this.element.remove();
    this.content.replaceChildren();
    this.emitter.emit("destroy");
    this.emitter.dispose();
  }
};
