import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

import { useVoiceDraftSend } from "./useVoiceDraftSend";

type State = { readonly blocked: boolean; readonly dictating: boolean };

function setup(initial: State) {
  const send = vi.fn();
  let request = () => {};
  function Composer(props: State) {
    request = useVoiceDraftSend({ ...props, send });
    return null;
  }
  const root = createRoot(document.createElement("div"));
  const render = (state: State) => act(() => root.render(<Composer {...state} />));
  render(initial);
  return {
    send,
    render,
    request: () => act(() => request()),
    [Symbol.dispose]: () => act(() => root.unmount()),
  };
}

it("sends the draft as soon as a sent voice message lands in it", () => {
  using composer = setup({ blocked: false, dictating: false });

  composer.request();
  expect(composer.send).toHaveBeenCalledTimes(1);
  composer.request();
  expect(composer.send).toHaveBeenCalledTimes(2);
});

// The words of a dictated new chat landed while its screen was busy starting the chat, and the
// one-shot send was dropped: they stayed in the draft until someone noticed hours later.
it("sends once the composer is free when the words land while it is busy", () => {
  using composer = setup({ blocked: true, dictating: false });

  composer.request();
  expect(composer.send).not.toHaveBeenCalled();

  composer.render({ blocked: false, dictating: false });
  expect(composer.send).toHaveBeenCalledTimes(1);

  composer.render({ blocked: true, dictating: false });
  composer.render({ blocked: false, dictating: false });
  expect(composer.send).toHaveBeenCalledTimes(1);
});

it("leaves the words to a dictation into the same draft, which carries them", () => {
  using composer = setup({ blocked: true, dictating: false });

  composer.request();
  composer.render({ blocked: true, dictating: true });
  composer.render({ blocked: false, dictating: false });
  expect(composer.send).not.toHaveBeenCalled();
});
