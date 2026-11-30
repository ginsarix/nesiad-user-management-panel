"use client";

import { TriangleAlert } from "lucide-react";
import { useState } from "react";
import { CollectionsSection } from "@/components/collections-section";
import { PaymentsSection } from "@/components/payments-section";
import { Field, FieldLabel } from "@/components/ui/field";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { isCarryStale, periodTitle } from "@/lib/cash-account-periods";
import type { CashAccount } from "@/lib/fetches/cash-account";
import { formatAmount } from "@/lib/money";
import { cn } from "@/lib/utils";
import { CarryOverButton } from "./carry-over-button";

type Period = CashAccount["periods"][number];

function Figure({ label, amount }: { label: string; amount: string }) {
  return (
    <div className="flex flex-col gap-0.5">
      <span className="text-xs text-muted-foreground">{label}</span>
      <span
        className={cn(
          "font-medium tabular-nums",
          amount.startsWith("-") && "text-destructive",
        )}
      >
        {formatAmount(amount)}
      </span>
    </div>
  );
}

/**
 * The Dönem picker and the picked period's figures and records; opens on
 * `openingPeriodId`
 */
export function PeriodView({ account }: { account: CashAccount }) {
  const { periods } = account;
  if (periods.length === 0) {
    return (
      <p className="rounded-lg border bg-card p-10 text-center text-sm text-muted-foreground">
        Bu hesabın dönemi yok. Düzenle&apos;den dönem ekleyin.
      </p>
    );
  }
  const opening = account.openingPeriodId ?? periods[0].id;
  // a new opening period (e.g. after an edit) resets the pick
  return <PeriodPicker key={opening} account={account} opening={opening} />;
}

function PeriodPicker({
  account,
  opening,
}: {
  account: CashAccount;
  opening: number;
}) {
  const { periods } = account;
  const [pickedId, setPickedId] = useState(opening);
  // the picked period may have been deleted meanwhile
  const period =
    periods.find((p) => p.id === pickedId) ??
    periods.find((p) => p.id === opening) ??
    periods[0];
  const items = periods.map((p) => ({
    value: String(p.id),
    label: periodTitle(p),
  }));

  return (
    <div className="flex flex-col gap-3">
      <Field className="w-full sm:w-64">
        <FieldLabel htmlFor="period">Dönem</FieldLabel>
        <Select
          items={items}
          value={String(period.id)}
          onValueChange={(value) => setPickedId(Number(value))}
        >
          <SelectTrigger id="period" className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {items.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                {item.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Field>
      <div className="flex flex-col gap-4">
        <PeriodSummary account={account} period={period} />
        <div className="grid items-start gap-4 xl:grid-cols-2">
          <CollectionsSection
            of="cashAccount"
            id={account.id}
            canAdd={account.active}
            from={period.startDate}
            to={period.endDate}
          />
          <PaymentsSection
            of="cashAccount"
            id={account.id}
            canAdd={account.active}
            from={period.startDate}
            to={period.endDate}
          />
        </div>
      </div>
    </div>
  );
}

function PeriodSummary({
  account,
  period,
}: {
  account: CashAccount;
  period: Period;
}) {
  const source = account.periods.find(
    (p) => p.id === period.carriedFromPeriodId,
  );
  const stale =
    source !== undefined && isCarryStale(period, period.sourceBalance);

  return (
    <section className="flex flex-col gap-3 rounded-lg border bg-card p-4">
      <div className="flex flex-wrap gap-x-8 gap-y-3">
        <Figure label="Başlangıç Bakiyesi" amount={period.openingBalance} />
        <Figure label="Tahsilatlar" amount={period.collected} />
        <Figure label="Ödemeler" amount={period.paid} />
        <Figure label="Bakiye" amount={period.balance} />
      </div>
      {stale && source && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-amber-500/50 bg-amber-500/10 px-4 py-2.5 text-sm text-amber-900 dark:text-amber-200">
          <TriangleAlert className="size-4 shrink-0" />
          <span>
            {periodTitle(source)} döneminden devredilen{" "}
            {formatAmount(period.carriedAmount ?? "0")}; kaynağın güncel
            bakiyesi {formatAmount(source.balance)}.
          </span>
          <CarryOverButton
            accountId={account.id}
            from={source}
            to={period}
            label="Tekrar devir et"
            size="sm"
          />
        </div>
      )}
    </section>
  );
}
