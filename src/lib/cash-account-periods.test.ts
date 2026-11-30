import { describe, expect, it } from "vitest";
import {
  currentPeriodOf,
  defaultCarryPair,
  defaultPeriodEnd,
  isCarryStale,
  nextPeriodStart,
  openingPeriodOf,
  periodIndexFor,
  periodRangeText,
  periodsAuditText,
  periodTitle,
} from "./cash-account-periods";

const P = [
  { id: 1, startDate: "2025-01-01", endDate: "2025-12-31" },
  { id: 2, startDate: "2026-03-01", endDate: "2026-12-31" },
  { id: 3, startDate: "2027-01-01", endDate: "2027-12-31" },
];

describe("periodIndexFor", () => {
  it("finds the period whose range holds the date, bounds included", () => {
    expect(periodIndexFor(P, "2024-12-31")).toBe(-1);
    expect(periodIndexFor(P, "2025-01-01")).toBe(0);
    expect(periodIndexFor(P, "2025-12-31")).toBe(0);
    expect(periodIndexFor(P, "2026-12-31")).toBe(1);
    expect(periodIndexFor(P, "2027-01-01")).toBe(2);
    expect(periodIndexFor([], "2026-01-01")).toBe(-1);
  });

  it("is -1 in a gap and after the last end", () => {
    expect(periodIndexFor(P, "2026-01-15")).toBe(-1);
    expect(periodIndexFor(P, "2028-01-01")).toBe(-1);
  });
});

describe("currentPeriodOf", () => {
  it("is the period today falls in", () => {
    expect(currentPeriodOf(P, "2026-11-25")?.id).toBe(2);
  });

  it("is null before every period, in a gap and after the last", () => {
    expect(currentPeriodOf(P, "2024-06-01")).toBeNull();
    expect(currentPeriodOf(P, "2026-02-01")).toBeNull();
    expect(currentPeriodOf(P, "2028-02-01")).toBeNull();
    expect(currentPeriodOf([], "2024-06-01")).toBeNull();
  });
});

describe("openingPeriodOf", () => {
  it("is the current period while there is one", () => {
    expect(openingPeriodOf(P, "2026-11-25")?.id).toBe(2);
  });

  it("is the latest started one in a gap or after every end", () => {
    expect(openingPeriodOf(P, "2026-02-01")?.id).toBe(1);
    expect(openingPeriodOf(P, "2030-01-01")?.id).toBe(3);
  });

  it("is the first before every period, null without any", () => {
    expect(openingPeriodOf(P, "2020-01-01")?.id).toBe(1);
    expect(openingPeriodOf([], "2020-01-01")).toBeNull();
  });
});

describe("defaultPeriodEnd", () => {
  it("is a year after the start, minus a day", () => {
    expect(defaultPeriodEnd("2026-01-01")).toBe("2026-12-31");
    expect(defaultPeriodEnd("2026-03-15")).toBe("2027-03-14");
    // as Postgres's + interval '1 year' does in the migration
    expect(defaultPeriodEnd("2024-02-29")).toBe("2025-02-27");
  });
});

describe("nextPeriodStart", () => {
  it("is the day after the end", () => {
    expect(nextPeriodStart("2025-12-31")).toBe("2026-01-01");
    expect(nextPeriodStart("2024-02-28")).toBe("2024-02-29");
  });
});

describe("periodTitle", () => {
  it("is start / end", () => {
    expect(
      periodTitle({ startDate: "2026-01-01", endDate: "2026-12-31" }),
    ).toBe("01.01.2026 / 31.12.2026");
  });
});

describe("periodRangeText", () => {
  it("writes the range", () => {
    expect(periodRangeText("2026-01-01", "2026-12-31")).toBe(
      "01.01.2026 – 31.12.2026",
    );
  });
});

describe("isCarryStale", () => {
  const link = { carriedFromPeriodId: 1, carriedAmount: "100.00" };

  it("is stale when the source's Bakiye moved since the devir", () => {
    expect(isCarryStale(link, "100.00")).toBe(false);
    expect(isCarryStale(link, "150.00")).toBe(true);
  });

  it("is never stale without a devir link or a source Bakiye", () => {
    expect(
      isCarryStale(
        { carriedFromPeriodId: null, carriedAmount: null },
        "150.00",
      ),
    ).toBe(false);
    expect(isCarryStale(link, null)).toBe(false);
  });
});

describe("periodsAuditText", () => {
  it("lists periods sorted by date", () => {
    expect(
      periodsAuditText([
        {
          startDate: "2026-01-01",
          endDate: "2026-12-31",
          openingBalance: "-50.00",
        },
        {
          startDate: "2025-01-01",
          endDate: "2025-12-31",
          openingBalance: "1250.50",
        },
      ]),
    ).toBe(
      "01.01.2025 – 31.12.2025: 1.250,50 TL; 01.01.2026 – 31.12.2026: -50,00 TL",
    );
    expect(periodsAuditText([])).toBe("—");
  });
});

describe("defaultCarryPair", () => {
  it("is null with a single period", () => {
    expect(defaultCarryPair(P.slice(0, 1), 0)).toBeNull();
  });

  it("carries into the current period from the one before it", () => {
    expect(defaultCarryPair(P, 1)).toEqual({ fromId: 1, toId: 2 });
    expect(defaultCarryPair(P, 2)).toEqual({ fromId: 2, toId: 3 });
  });

  it("carries into the second period when the current one is the first or none", () => {
    expect(defaultCarryPair(P, 0)).toEqual({ fromId: 1, toId: 2 });
    expect(defaultCarryPair(P, -1)).toEqual({ fromId: 1, toId: 2 });
  });
});
