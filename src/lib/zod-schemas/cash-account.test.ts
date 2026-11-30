import { describe, expect, it } from "vitest";
import {
  cashAccountCreateSchema,
  cashAccountFormSchema,
  cashAccountToApi,
  END_BEFORE_START_MESSAGE,
  OVERLAPPING_PERIODS_MESSAGE,
} from "./cash-account";

const values = {
  name: "Merkez Kasa",
  active: true,
  periods: [
    {
      id: 7,
      startDate: "01.01.2026",
      endDate: "31.12.2026",
      openingBalance: "1.250,50",
    },
  ],
};

describe("cashAccountToApi", () => {
  it("sends the periods when they were edited", () => {
    expect(cashAccountToApi(values, { periodsEdited: true })).toEqual({
      name: "Merkez Kasa",
      active: true,
      periods: [
        {
          id: 7,
          startDate: "2026-01-01",
          endDate: "2026-12-31",
          openingBalance: "1250.50",
        },
      ],
    });
  });

  it("leaves the periods out when they weren't, so a stale form can't undo a devir", () => {
    expect(cashAccountToApi(values, { periodsEdited: false })).toEqual({
      name: "Merkez Kasa",
      active: true,
    });
  });
});

/** The issues of an API body with these [start, end] periods */
function apiIssues(ranges: [string, string][]) {
  const result = cashAccountCreateSchema.safeParse({
    name: "Kasa",
    active: true,
    periods: ranges.map(([startDate, endDate]) => ({
      startDate,
      endDate,
      openingBalance: "0.00",
    })),
  });
  return (result.error?.issues ?? []).map((issue) => ({
    path: issue.path.join("."),
    message: issue.message,
  }));
}

describe("period ranges", () => {
  it("refuses an end before the start; a one-day period is fine", () => {
    expect(apiIssues([["2026-01-02", "2026-01-01"]])).toEqual([
      { path: "periods.0.endDate", message: END_BEFORE_START_MESSAGE },
    ]);
    expect(apiIssues([["2026-01-01", "2026-01-01"]])).toEqual([]);
  });

  it("refuses overlaps on the later-starting period, in any order", () => {
    expect(
      apiIssues([
        ["2025-12-31", "2026-12-31"],
        ["2025-01-01", "2025-12-31"],
      ]),
    ).toEqual([
      { path: "periods.0.startDate", message: OVERLAPPING_PERIODS_MESSAGE },
    ]);
    expect(
      apiIssues([
        ["2025-01-01", "2025-12-31"],
        ["2025-01-01", "2025-03-31"],
      ]),
    ).toEqual([
      { path: "periods.1.startDate", message: OVERLAPPING_PERIODS_MESSAGE },
    ]);
  });

  it("allows touching periods and gaps", () => {
    expect(
      apiIssues([
        ["2025-01-01", "2025-12-31"],
        ["2026-01-01", "2026-06-30"],
        ["2026-09-01", "2026-12-31"],
      ]),
    ).toEqual([]);
  });

  it("checks the form's gg.aa.yyyy rows the same way", () => {
    const result = cashAccountFormSchema.safeParse({
      name: "Kasa",
      active: true,
      periods: [
        { startDate: "01.01.2025", endDate: "31.12.2025", openingBalance: "" },
        { startDate: "01.06.2025", endDate: "31.12.2026", openingBalance: "" },
        { startDate: "01.01.2027", endDate: "31.12.2026", openingBalance: "" },
      ],
    });
    expect(
      result.error?.issues.map((issue) => [
        issue.path.join("."),
        issue.message,
      ]),
    ).toEqual([
      ["periods.2.endDate", END_BEFORE_START_MESSAGE],
      ["periods.1.startDate", OVERLAPPING_PERIODS_MESSAGE],
    ]);
  });
});
