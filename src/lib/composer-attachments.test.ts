import { describe, expect, it } from "vitest";
import {
  MAX_TEXT_ATTACHMENT_BYTES, attachmentPayloads, makeTextAttachment, mimeTypeForTextPath,
  makeImageAttachment, mimeTypeForImagePath, utf8Base64,
} from "./composer-attachments";

describe("composer text attachments", () => {
  it("encodes supported text as UTF-8 base64 without retaining the local path", () => {
    const attachment = makeTextAttachment("C:\\private\\notes\\café.md", "café", 5);
    expect(attachment).toMatchObject({ name: "café.md", mimeType: "text/markdown", size: 5 });
    expect(attachment?.data).toBe(utf8Base64("café"));
    expect(attachment?.id).toContain("C:\\private\\notes\\café.md");
    expect(attachmentPayloads(attachment ? [attachment] : [])).toEqual([{
      name: "café.md", mimeType: "text/markdown", data: utf8Base64("café"), size: 5,
    }]);
  });

  it("accepts structured text and rejects unsupported or oversized files", () => {
    expect(mimeTypeForTextPath("C:/work/config.json")).toBe("application/json");
    expect(mimeTypeForTextPath("C:/work/photo.png")).toBeNull();
    expect(makeTextAttachment("C:/work/photo.png", "not an image", 12)).toBeNull();
    expect(makeTextAttachment("C:/work/large.txt", "x", MAX_TEXT_ATTACHMENT_BYTES + 1)).toBeNull();
  });

  it("accepts only bounded common image formats", () => {
    expect(mimeTypeForImagePath("C:/images/reference.webp")).toBe("image/webp");
    expect(mimeTypeForImagePath("C:/images/reference.svg")).toBeNull();
    expect(makeImageAttachment("C:/images/reference.png", "aW1hZ2U=", 5)).toMatchObject({
      name: "reference.png", mimeType: "image/png", data: "aW1hZ2U=", size: 5,
    });
    expect(makeImageAttachment("C:/images/reference.svg", "aW1hZ2U=", 5)).toBeNull();
  });
});
