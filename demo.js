module.exports = {
  version: 1,
  dependencies: ["more-icons"],
  viewport: { width: 940, height: 630 },
  async prepare({ open, state }) {
    state.view = await open("Review.eml");
    await state.view.ready;
  },
  scenes: [
    {
      id: "message",
      file: "demo.png",
      caption: "Open an attachment from the message bar or load blocked images on demand.",
      async run({ state }) {
        state.view.focus();
      },
      ready({ state }) {
        return (
          !!state.view.element.querySelector(".eml-body table") &&
          !!state.view.viewport.querySelector("a[data-link-address]") &&
          !!state.view.viewport.querySelector("details[open] blockquote") &&
          !!state.view.element.querySelector(".eml-file .mi-icon") &&
          !!state.view.element.querySelector(".eml-load-images") &&
          !!state.view.element.querySelector(".eml-address a")
        );
      },
    },
  ],
};
