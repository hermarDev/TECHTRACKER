import { afterEach, describe, expect, it, vi } from "vitest";
import { stripImageExif } from "@/lib/image-exif";

describe("stripImageExif", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("returns non-image files (PDF) unchanged", async () => {
    const pdf = new File(["%PDF-1.7\n"], "report.pdf", { type: "application/pdf" });
    const result = await stripImageExif(pdf);
    expect(result).toBe(pdf);
  });

  it("re-encodes image uploads via canvas to strip EXIF metadata", async () => {
    const close = vi.fn();
    const drawImage = vi.fn();
    const toBlob = vi.fn((cb: (blob: Blob | null) => void, type?: string) => {
      cb(new Blob(["stripped-image"], { type: type ?? "image/jpeg" }));
    });
    const fakeCanvas = {
      width: 0,
      height: 0,
      getContext: () => ({ drawImage }),
      toBlob,
    };

    vi.stubGlobal("createImageBitmap", vi.fn(async () => ({ width: 800, height: 600, close })));
    vi.stubGlobal("document", {
      createElement: vi.fn(() => fakeCanvas),
    });

    const raw = new File(["Exif\0\0GPS-DATA"], "photo.jpg", { type: "image/jpeg" });
    const cleaned = await stripImageExif(raw);

    expect(cleaned).not.toBe(raw);
    expect(cleaned.name).toBe("photo.jpg");
    expect(cleaned.type).toBe("image/jpeg");
    expect(drawImage).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledOnce();
    expect(await cleaned.text()).toBe("stripped-image");
  });
});
