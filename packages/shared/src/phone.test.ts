import { describe, expect, test } from "bun:test";
import { normalizePhone, parseE164PhoneNumber } from "./phone";

describe("phone normalization", () => {
  test("normalizes national numbers with the line country", () => {
    expect(normalizePhone("(202) 555-0123", "US")).toBe("+12025550123");
    expect(normalizePhone("13800138000", "CN")).toBe("+8613800138000");
    expect(normalizePhone("020 7946 0958", "GB")).toBe("+442079460958");
  });

  test("keeps already international numbers and non-number senders", () => {
    expect(normalizePhone("+1 202 555 0123", "GB")).toBe("+12025550123");
    expect(normalizePhone("12345", "US")).toBeNull();
    expect(normalizePhone("Google", "US")).toBeNull();
    expect(normalizePhone("", "US")).toBeNull();
  });

  test("validates E.164 line numbers", () => {
    expect(parseE164PhoneNumber("+12025550123")).toBe("+12025550123");
    expect(() => parseE164PhoneNumber("2025550123")).toThrow();
  });
});
