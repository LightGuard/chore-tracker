import { describe, expect, it } from "vitest";
import { calculateAge, formatCurrentAge, minimumAgeLabel } from "./age";

describe("calculateAge", () => {
  it("reaches the age on the birthday itself", () => {
    expect(calculateAge("2018-11-25", new Date(2026, 10, 25))).toBe(8);
    expect(calculateAge("2018-11-26", new Date(2026, 10, 25))).toBe(7);
    expect(calculateAge("2018-11-24", new Date(2026, 10, 25))).toBe(8);
  });

  it("handles leap-day birthdays", () => {
    expect(calculateAge("2020-02-29", new Date(2028, 1, 28))).toBe(7);
    expect(calculateAge("2020-02-29", new Date(2028, 2, 1))).toBe(8);
  });

  it("returns null for malformed input", () => {
    expect(calculateAge("25-11-2018", new Date(2026, 10, 25))).toBeNull();
  });
});

describe("formatCurrentAge", () => {
  it("formats the current age and handles a missing date of birth", () => {
    expect(formatCurrentAge("2018-11-25", new Date(2026, 10, 25))).toBe("Age 8");
    expect(formatCurrentAge(null, new Date(2026, 10, 25))).toBeNull();
  });
});

describe("minimumAgeLabel", () => {
  it("describes set and unset minimum ages", () => {
    expect(minimumAgeLabel(null)).toBe("No minimum age");
    expect(minimumAgeLabel(12)).toBe("Minimum age 12");
    expect(minimumAgeLabel(0)).toBe("Minimum age 0");
  });
});
