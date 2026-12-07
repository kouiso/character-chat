import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ReferenceImagePicker, type ReferenceImageValue } from "./reference-image-picker";

const readers: ManualReader[] = [];

class ManualReader {
  onerror: (() => void) | null = null;
  onload: (() => void) | null = null;
  result = "";
  constructor() {
    readers.push(this);
  }
  readAsDataURL(file: File) {
    this.result = `data:${file.type};base64,${btoa(file.name)}`;
  }
  finish() {
    this.onload?.();
  }
}

const pngFile = (name: string) => new File(["x"], name, { type: "image/png" });

describe("ReferenceImagePicker", () => {
  afterEach(() => {
    cleanup();
    readers.length = 0;
    vi.unstubAllGlobals();
  });

  it("先に選んだ画像の読み込みが後から終わっても、最後に選んだ画像を上書きしない", async () => {
    vi.stubGlobal("FileReader", ManualReader);
    const onChange = vi.fn<(next: ReferenceImageValue | null) => void>();
    render(
      <ReferenceImagePicker
        value={null}
        instruction=""
        disabled={false}
        onChange={onChange}
        onInstruction={() => {}}
      />,
    );
    const input = screen.getByLabelText("参照画像から作る");
    fireEvent.change(input, { target: { files: [pngFile("a.png")] } });
    fireEvent.change(input, { target: { files: [pngFile("b.png")] } });
    expect(readers).toHaveLength(2);

    readers[1]?.finish();
    await waitFor(() => expect(onChange).toHaveBeenCalledTimes(1));
    readers[0]?.finish();
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange.mock.calls[0]?.[0]?.name).toBe("b.png");
  });

  it("読み込み中に外すと、あとから終わった読み込みで画像が戻らない", async () => {
    vi.stubGlobal("FileReader", ManualReader);
    const onChange = vi.fn<(next: ReferenceImageValue | null) => void>();
    const current: ReferenceImageValue = {
      name: "old.png",
      mediaType: "image/png",
      data: "AA==",
      previewUrl: "data:image/png;base64,AA==",
    };
    render(
      <ReferenceImagePicker
        value={current}
        instruction=""
        disabled={false}
        onChange={onChange}
        onInstruction={() => {}}
      />,
    );
    fireEvent.change(screen.getByLabelText("参照画像から作る"), {
      target: { files: [pngFile("new.png")] },
    });
    fireEvent.click(screen.getByRole("button", { name: "参照画像を外す" }));
    readers[0]?.finish();
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith(null);
  });

  it("作っている間は依頼文も編集できない", () => {
    const value: ReferenceImageValue = {
      name: "a.png",
      mediaType: "image/png",
      data: "AA==",
      previewUrl: "data:image/png;base64,AA==",
    };
    render(
      <ReferenceImagePicker
        value={value}
        instruction="夕方"
        disabled
        onChange={() => {}}
        onInstruction={() => {}}
      />,
    );
    expect(screen.getByLabelText("参照画像への依頼")).toBeDisabled();
  });
});
