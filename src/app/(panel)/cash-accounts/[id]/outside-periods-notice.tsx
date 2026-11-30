import { TriangleAlert } from "lucide-react";
import Link from "next/link";
import type { CashAccount } from "@/lib/fetches/cash-account";

/**
 * Tahsilatlar and ödemeler dated in none of the account's periods (saved
 * before periods had end dates, or before the first one) count in no
 * Bakiye; this says so, with links to the account's records, while there
 * are any
 */
export function OutsidePeriodsNotice({ account }: { account: CashAccount }) {
  const { collectionCount, paymentCount } = account.outside;
  if (collectionCount + paymentCount === 0) return null;
  const query = `cashAccount=${account.id}`;

  return (
    <p className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border border-amber-500/50 bg-amber-500/10 px-4 py-2.5 text-sm text-amber-900 dark:text-amber-200">
      <TriangleAlert className="size-4 shrink-0" />
      <span>
        {collectionCount + paymentCount} kayıt hesabın hiçbir dönemine girmiyor;
        bakiyelere sayılmaz.
      </span>
      {collectionCount > 0 && (
        <Link href={`/collections?${query}`} className="underline">
          Tahsilatlar ({collectionCount})
        </Link>
      )}
      {paymentCount > 0 && (
        <Link href={`/payments?${query}`} className="underline">
          Ödemeler ({paymentCount})
        </Link>
      )}
    </p>
  );
}
