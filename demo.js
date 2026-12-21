module.exports = {
  version: 1,
  dependencies: ["more-icons"],
  viewport: { width: 940, height: 590 },
  async prepare({ open, state }) {
    state.view = await open("Review.eml");
    await state.view.ready;
  },
  scenes: [
    {
      id: "message",
      file: "demo.png",
      caption: "The message bar keeps recipients and attachments above the scrollable email.",
      async run({ state }) {
        state.view.focus();
      },
      ready({ state }) {
        return (
          !!state.view.element.querySelector(".eml-body table") &&
          !!state.view.element.querySelector(".eml-file .mi-icon") &&
          !!state.view.element.querySelector(".eml-address a")
        );
      },
    },
  ],
};
