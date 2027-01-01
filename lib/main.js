const { CompositeDisposable, Disposable } = require("lumine");
const path = require("node:path");

const isEml = (file) => typeof file === "string" && path.extname(file).toLowerCase() === ".eml";
const sourceScope = "lumine-text-editor:not([mini])";
const linkScope = ".eml-preview .eml-body a[data-link-address]";

function linkText(target) {
  const link = target.closest(linkScope);
  const label = link.textContent.replace(/\s+/g, " ").trim();
  if (URL.canParse(label) && new URL(label).href === link.dataset.linkAddress) return "";
  return label;
}

function sourceFor(event) {
  const editor = event.target?.closest?.(sourceScope)?.getModel?.();
  return isEml(editor?.getPath()) ||
    (editor?.getPath() && editor.getGrammar().scopeName === "text.eml")
    ? editor
    : null;
}

module.exports = {
  initialize() {
    this.views ??= new Map();
    this.imageEditors ??= new Set();
  },

  consumeImageEditor(service) {
    if (typeof service?.openFromDataUrl !== "function") return new Disposable();
    const provider = { service, controller: new AbortController() };
    this.imageEditors.add(provider);
    lumine.commands.invalidateAvailability();
    return new Disposable(() => {
      this.imageEditors.delete(provider);
      provider.controller.abort();
      lumine.commands.invalidateAvailability();
    });
  },

  activate() {
    const viewFor = (event) => this.views.get(event.target?.closest?.(".eml-preview"));
    const action = (description, run, enabled = () => true) => ({
      description,
      isAvailable: (event) => {
        const view = viewFor(event);
        return Boolean(view && !view.destroyed && enabled(view, event.target));
      },
      didDispatch: (event) => {
        const view = viewFor(event);
        if (view && enabled(view, event.target)) {
          return view.run(() => run(view, event.target));
        }
      },
    });
    this.subscriptions = new CompositeDisposable(
      lumine.contextMenu.add({
        [linkScope]: [
          {
            label: "Copy Link Text",
            command: "eml-preview:copy-link-text",
            after: ["eml-preview:copy-link-address"],
            shouldDisplay: ({ target }) => !!linkText(target),
          },
        ],
        ".eml-preview .eml-body img": [
          {
            label: "Open in Image Editor",
            command: "eml-preview:open-in-image-editor",
            before: ["eml-preview:copy-image"],
            shouldDisplay: () => this.imageEditors.size > 0,
          },
          {
            label: "Copy Image Address",
            command: "eml-preview:copy-image-address",
            after: ["eml-preview:copy-image"],
            before: ["eml-preview:save-image-as"],
            shouldDisplay: (event) => !!viewFor(event)?.imageFor(event.target)?.sourceUrl,
          },
        ],
        ".eml-preview": [
          {
            label: "Copy",
            command: "core:copy",
            before: ["core:select-all"],
            shouldDisplay: (event) => !!viewFor(event)?.selectedText(event.target),
          },
        ],
      }),
      lumine.workspace.addPathOpener({
        id: "eml-preview",
        label: "EML Preview",
        canOpen: isEml,
        handlesItem: (item) => this.views.has(item?.getElement?.()),
        open: (filePath, { pane } = {}) =>
          this.create({ filePath }, lumine.workspace.getTextEditorForPath(filePath, { pane })),
      }),
      lumine.commands.add(sourceScope, {
        "eml-preview:toggle": {
          description: "Show or close this message beside its source.",
          isAvailable: (event) => Boolean(sourceFor(event)),
          didDispatch: (event) => {
            const editor = sourceFor(event);
            if (!editor) return;
            const pane = lumine.workspace.paneForItem(editor);
            if (!pane) return;
            for (const view of this.views.values()) {
              const owner = lumine.workspace.paneForItem(view);
              if (
                owner &&
                owner.getContainer() === pane.getContainer() &&
                view.getPath() === editor.getPath()
              )
                return owner.destroyItem(view);
            }
            if (!isEml(editor.getPath())) {
              return lumine.workspace.open(this.create({ filePath: editor.getPath() }, editor), {
                pane,
                split: "right",
                activatePane: false,
              });
            }
            return lumine.workspace.open(editor.getPath(), {
              opener: "eml-preview",
              pane,
              split: "right",
              activatePane: false,
            });
          },
        },
      }),
      lumine.commands.add(linkScope, {
        "eml-preview:open-link-in-browser": action(
          "Confirm and open this link in the default browser.",
          (view, target) => view.visit(target.closest(linkScope).dataset.linkAddress),
        ),
        "eml-preview:copy-link-address": action(
          "Copy the destination URL to the clipboard.",
          (_view, target) => lumine.clipboard.write(target.closest(linkScope).dataset.linkAddress),
        ),
        "eml-preview:copy-link-text": action(
          "Copy the text displayed for this link.",
          (_view, target) => lumine.clipboard.write(linkText(target)),
          (_view, target) => !!linkText(target),
        ),
      }),
      lumine.commands.add(".eml-preview .eml-head .eml-subject", {
        "eml-preview:copy-subject": action("Copy the subject of this message.", (view) =>
          lumine.clipboard.write(view.message.headers.get("subject")),
        ),
      }),
      lumine.commands.add(".eml-preview a[data-email-address]", {
        "eml-preview:copy-email-address": action(
          "Copy only the email address to the clipboard.",
          (_view, target) =>
            lumine.clipboard.write(target.closest("a[data-email-address]").dataset.emailAddress),
        ),
      }),
      lumine.commands.add(".eml-preview .eml-body img", {
        "eml-preview:open-in-image-editor": action(
          "Open this image in a temporary editor tab.",
          (view, target) => view.openInImageEditor(target, this.imageEditors.values().next().value),
          (view, target) => this.imageEditors.size > 0 && !!view.imageFor(target),
        ),
        "eml-preview:copy-image": action(
          "Copy this image to the clipboard at its original size.",
          (view, target) => view.copyImage(target),
          (view, target) => !!view.imageFor(target),
        ),
        "eml-preview:copy-image-address": action(
          "Copy the original URL of this remote image.",
          (view, target) => lumine.clipboard.write(view.imageFor(target).sourceUrl),
          (view, target) => !!view.imageFor(target)?.sourceUrl,
        ),
        "eml-preview:save-image-as": action(
          "Save the displayed image to a chosen location.",
          (view, target) => view.saveAttachments(view.imageFor(target)),
          (view, target) => !!view.imageFor(target),
        ),
      }),
      lumine.commands.add(".eml-preview .eml-file", {
        "eml-preview:open-attachment": action(
          "Open this attachment in the workspace.",
          (view, target) => view.openAttachment(view.attachmentFor(target).file),
          (view, target) => view.attachmentFor(target)?.canOpen,
        ),
        "eml-preview:copy-file-name": action(
          "Copy the name of this attachment.",
          (view, target) => lumine.clipboard.write(view.attachmentFor(target).file.name),
          (view, target) => !!view.attachmentFor(target),
        ),
        "eml-preview:save-attachment-as": action(
          "Save this attachment to a chosen location.",
          (view, target) => view.saveAttachments(view.attachmentFor(target).file),
          (view, target) => !!view.attachmentFor(target),
        ),
      }),
      lumine.commands.add(".eml-preview", {
        "eml-preview:toggle": action("Close this message preview.", (view) => view.close()),
        "eml-preview:open-source": action("Open the original message in a text editor.", (view) =>
          view.openSource(),
        ),
        "eml-preview:toggle-plain-text": action(
          "Switch between HTML and plain text.",
          (view) => view.toggleText(),
          (v) => v.hasAlternatives(),
        ),
        "eml-preview:toggle-headers": action(
          "Show or hide the original message headers.",
          (view) => view.toggleHeaders(),
          (v) => !!v.message?.raw,
        ),
        "eml-preview:save-all-attachments": action(
          "Save the attached files to a folder.",
          (view) => view.saveAttachments(),
          (v) => !!v.message?.attachments.length,
        ),
        "eml-preview:print": action(
          "Print the displayed message.",
          (view) => view.print(),
          (v) => !!v.message,
        ),
        "core:copy": (event) => viewFor(event)?.copySelection(event),
        "core:select-all": (event) => viewFor(event)?.selectAll(event),
      }),
    );
  },

  create(state, editor) {
    this.initialize();
    const Preview = require("./preview");
    const MessageReader = require("./message-reader");
    this.reader ??= new MessageReader();
    const view = new Preview(
      state,
      editor,
      (options, source) => this.create(options, source),
      this.reader,
    );
    this.views.set(view.element, view);
    view.onDidDestroy(() => this.views.delete(view.element));
    return view;
  },

  deserializePreview(state) {
    if (typeof state?.filePath === "string" && path.isAbsolute(state.filePath))
      return this.create(state);
  },

  provideMessage() {
    const views = this.views;
    return {
      itemForTarget(target) {
        return views.get(target?.closest?.("[data-eml-message]")) ?? null;
      },
      getSource(item, options) {
        if (views.get(item?.element) !== item || !item) return null;
        return item.getMessageSource(options);
      },
      openSource(item) {
        if (item && views.get(item.element) === item) return item.openSource();
      },
    };
  },

  provideNavigationAdapter() {
    const views = this.views;
    return {
      handlesItem: (item) => !!item && views.get(item.element) === item,
      observeHeaders: (view, publish) => require("./navigation").observe(view, publish),
      navigateTo: (view, header, options) =>
        require("./navigation").navigate(view, header, options),
    };
  },

  provideBackgroundTips() {
    return {
      packageName: "eml-preview",
      tips: ["Open an EML message to read its contents and save its attachments."],
    };
  },

  deactivate() {
    this.subscriptions?.dispose();
    for (const provider of this.imageEditors ?? []) provider.controller.abort();
    this.imageEditors?.clear();
    for (const view of this.views?.values() ?? []) view.close();
    this.reader?.dispose();
    this.reader = null;
  },
};
