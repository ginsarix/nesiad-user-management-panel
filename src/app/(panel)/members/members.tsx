"use client";

import { useQuery } from "@tanstack/react-query";
import {
  type ColumnVisibilityState,
  columnVisibilityFeature,
  createColumnHelper,
  createSortedRowModel,
  rowSortingFeature,
  type SortFn,
  type SortingState,
  tableFeatures,
  useTable,
} from "@tanstack/react-table";
import { FileSpreadsheet, Plus, SearchIcon } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { ColumnToggle } from "@/components/column-toggle";
import { formatDate, orDash, StatusTag } from "@/components/info-fields";
import { MemberAvatar as PersonAvatar } from "@/components/member-avatar";
import { SortableTableHeader } from "@/components/sortable-table-header";
import { buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Table, TableBody, TableCell, TableRow } from "@/components/ui/table";
import { usePersistedColumnVisibility } from "@/hooks/use-persisted-column-visibility";
import { membershipYears, todayInIstanbul } from "@/lib/dates";
import {
  getMembers,
  MEMBERS_EXPORT_URL,
  type MemberListItem,
} from "@/lib/fetches/member";
import { getSectors, type Sector } from "@/lib/fetches/sector";
import { rememberListSearch } from "@/lib/list-href";
import type { MemberStatus } from "@/lib/member-status";
import { formatAmount } from "@/lib/money";
import { compareTr, foldTr } from "@/lib/turkish";
import { CompanyLogo, SeniorityBadge } from "./_components/member-info";

const features = tableFeatures({
  columnVisibilityFeature,
  rowSortingFeature,
  sortedRowModel: createSortedRowModel(),
});

const sortTr: SortFn<typeof features, MemberListItem> = (a, b, columnId) =>
  compareTr(
    a.getValue<string | null>(columnId) ?? "",
    b.getValue<string | null>(columnId) ?? "",
  );

/** For ISO dates and numbers; empty values are placed via sortUndefined */
const sortByValue: SortFn<typeof features, MemberListItem> = (
  a,
  b,
  columnId,
) => {
  const left = a.getValue<string | number>(columnId);
  const right = b.getValue<string | number>(columnId);
  return left < right ? -1 : left > right ? 1 : 0;
};

/**
 * Aidat: "Ödendi" in green when tahakkuk and tahsilat match, what's still
 * owed in red, and an overpayment (negative) in the normal text color
 */
function AidatBalance({ balance }: { balance: string | null }) {
  if (balance === null) return orDash(null);
  const amount = Number(balance);
  if (amount === 0) {
    return (
      <span className="font-medium text-emerald-600 dark:text-emerald-400">
        Ödendi
      </span>
    );
  }
  return (
    <span
      className={
        amount > 0
          ? "font-medium text-destructive tabular-nums"
          : "tabular-nums"
      }
    >
      {formatAmount(balance)}
    </span>
  );
}

const helper = createColumnHelper<typeof features, MemberListItem>();

const columns = helper.columns([
  helper.accessor("name", {
    header: "Ad Soyad",
    enableHiding: false,
    sortFn: sortTr,
    cell: ({ row }) => (
      // long names are cut off; the full name shows on hover
      <span className="flex max-w-72 items-center gap-2">
        <PersonAvatar name={row.original.name} photo={row.original.photo} />
        <Link
          href={`/members/${row.original.id}`}
          title={row.original.name}
          className="truncate font-medium text-primary hover:underline"
        >
          {row.original.name}
        </Link>
        <StatusTag status={row.original.status} />
      </span>
    ),
  }),
  helper.accessor((member) => member.company?.title ?? "", {
    id: "company",
    header: "Firma",
    sortFn: sortTr,
    cell: ({ row }) => {
      const company = row.original.company;
      if (!company) return orDash(null);
      return (
        <span className="flex max-w-45 items-center gap-2">
          <CompanyLogo title={company.title} logo={company.logo} />
          <span className="truncate" title={company.title}>
            {company.title}
          </span>
        </span>
      );
    },
  }),
  helper.accessor("companyRole", {
    header: "Görev",
    sortFn: sortTr,
    cell: (info) => (
      <span
        className="block max-w-30 truncate"
        title={info.getValue() || undefined}
      >
        {orDash(info.getValue())}
      </span>
    ),
  }),
  helper.accessor((member) => member.company?.sectorName ?? "", {
    id: "sector",
    header: "Sektör",
    sortFn: sortTr,
    // long sector names are cut off; the full name shows on hover
    cell: (info) => (
      <span
        className="block max-w-40 truncate"
        title={info.getValue() || undefined}
      >
        {orDash(info.getValue())}
      </span>
    ),
  }),
  helper.accessor("mobilePhone", {
    header: "Cep Telefonu",
    enableSorting: false,
    cell: (info) => orDash(info.getValue()),
  }),
  helper.accessor("email", {
    header: "E-posta",
    enableSorting: false,
    cell: (info) => (
      <span className="block max-w-56 truncate" title={info.getValue() ?? ""}>
        {orDash(info.getValue())}
      </span>
    ),
  }),
  helper.accessor((member) => member.memberLoginDate ?? undefined, {
    id: "memberLoginDate",
    header: "Üye Giriş Tarihi",
    sortFn: sortByValue,
    sortUndefined: "last",
    cell: (info) => formatDate(info.getValue()),
  }),
  helper.accessor(
    (member) =>
      member.aidatBalance === null ? undefined : Number(member.aidatBalance),
    {
      id: "aidat",
      header: "Aidat",
      sortFn: sortByValue,
      sortUndefined: "last",
      // largest debt first on the first click
      sortDescFirst: true,
      cell: ({ row }) => <AidatBalance balance={row.original.aidatBalance} />,
    },
  ),
  helper.accessor(
    (member) => membershipYears(member.memberLoginDate) ?? undefined,
    {
      id: "seniority",
      header: "Kıdem",
      sortFn: sortByValue,
      sortUndefined: "last",
      // most senior first on the first click
      sortDescFirst: true,
      cell: ({ row }) => (
        <SeniorityBadge memberLoginDate={row.original.memberLoginDate} />
      ),
    },
  ),
  helper.accessor((member) => member.birthDate ?? undefined, {
    id: "birthDate",
    header: "Doğum Tarihi",
    sortFn: sortByValue,
    sortUndefined: "last",
    cell: (info) => formatDate(info.getValue()),
  }),
  helper.accessor("createdAt", {
    id: "appliedAt",
    header: "Başvuru Tarihi",
    sortFn: sortByValue,
    // the timestamp shown as the Istanbul calendar day
    cell: (info) => formatDate(todayInIstanbul(new Date(info.getValue()))),
  }),
  helper.accessor("poPositiveCardNo", {
    header: "PO Positive Card No",
    enableSorting: false,
    cell: (info) => orDash(info.getValue()),
  }),
  helper.accessor("notes", {
    header: "Notlar",
    enableSorting: false,
    cell: (info) => (
      <span className="block max-w-64 truncate" title={info.getValue() ?? ""}>
        {orDash(info.getValue())}
      </span>
    ),
  }),
]);

// Extra details that can be switched on from "Sütunlar"
const DEFAULT_COLUMN_VISIBILITY = {
  appliedAt: false,
  poPositiveCardNo: false,
  notes: false,
};

/**
 * Under Adaylar and Reddedilenler exactly these columns show, whatever the
 * saved choice: the member columns (login date, kıdem, sektör…) are empty for
 * an applicant. The saved cookie is left alone, so other filters keep it.
 */
const APPLICATION_COLUMNS = [
  "name",
  "company",
  "mobilePhone",
  "email",
  "appliedAt",
];
const ALL_COLUMNS = [
  ...APPLICATION_COLUMNS,
  "companyRole",
  "sector",
  "memberLoginDate",
  "aidat",
  "seniority",
  "birthDate",
  "poPositiveCardNo",
  "notes",
];
const APPLICATION_COLUMN_VISIBILITY: ColumnVisibilityState = Object.fromEntries(
  ALL_COLUMNS.map((id) => [id, APPLICATION_COLUMNS.includes(id)]),
);

function isApplicationStatus(status: StatusFilter) {
  return status === "candidate" || status === "rejected";
}

type StatusFilter = "no-company" | MemberStatus | "all";

const STATUS_ITEMS: { value: StatusFilter; label: string }[] = [
  { value: "active", label: "Aktif üyeler" },
  { value: "passive", label: "Pasif üyeler" },
  { value: "no-company", label: "Firmasız üyeler" },
  { value: "candidate", label: "Adaylar" },
  { value: "rejected", label: "Reddedilenler" },
  { value: "all", label: "Tüm üyeler" },
];

/** `?status=passive` / `candidate` / `rejected` / `all`; aktif when absent */
function parseStatus(value: string | null): StatusFilter {
  return STATUS_ITEMS.find((item) => item.value === value)?.value ?? "active";
}

function matchesStatus(member: MemberListItem, status: StatusFilter) {
  const hasCompany = member.company;
  return (
    // Tüm üyeler: everyone, with or without a company
    status === "all" ||
    // Firmasız üyeler: only members without a company, whatever their status
    (status === "no-company" && !hasCompany) ||
    // Aktif / Pasif / Adaylar / Reddedilenler: that status, and only members
    // with a company (members without one are listed only by the two above)
    (member.status === status && hasCompany)
  );
}

const SORTABLE_COLUMNS = [
  "name",
  "company",
  "companyRole",
  "sector",
  "birthDate",
  "memberLoginDate",
  "aidat",
  "seniority",
  "appliedAt",
];

/** Applications are read newest first; members by name */
function defaultSorting(status: StatusFilter): SortingState {
  return isApplicationStatus(status)
    ? [{ id: "appliedAt", desc: true }]
    : [{ id: "name", desc: false }];
}

/** `?sort=title` / `?sort=-sector` <-> table sorting state */
function parseSort(value: string | null, status: StatusFilter): SortingState {
  const desc = value?.startsWith("-") ?? false;
  const id = desc ? value?.slice(1) : value;
  return id && SORTABLE_COLUMNS.includes(id)
    ? [{ id, desc }]
    : defaultSorting(status);
}

function serializeSort([sort]: SortingState, status: StatusFilter) {
  const [fallback] = defaultSorting(status);
  if (!sort || (sort.id === fallback?.id && sort.desc === fallback.desc)) {
    return null;
  }
  return `${sort.desc ? "-" : ""}${sort.id}`;
}

/** `?sector=12`: a sector id */
function parseSector(value: string | null) {
  const id = Number(value);
  return value && Number.isSafeInteger(id) && id > 0 ? id : null;
}

const emptyMembers: MemberListItem[] = [];
const emptySectors: Sector[] = [];

export function Members({
  savedColumnVisibility,
}: {
  savedColumnVisibility: ColumnVisibilityState;
}) {
  const searchParams = useSearchParams();
  const [query, setQuery] = useState(() => searchParams.get("q") ?? "");
  const [sector, setSector] = useState(() =>
    parseSector(searchParams.get("sector")),
  );
  const [status, setStatus] = useState(() =>
    parseStatus(searchParams.get("status")),
  );
  const [sorting, setSorting] = useState(() =>
    parseSort(
      searchParams.get("sort"),
      parseStatus(searchParams.get("status")),
    ),
  );

  // Mirror the list state into the URL without a server round trip, so
  // back navigation and shared links restore it
  useEffect(() => {
    const params = new URLSearchParams();
    if (query) params.set("q", query);
    if (sector) params.set("sector", String(sector));
    if (status !== "active") params.set("status", status);
    const sort = serializeSort(sorting, status);
    if (sort) params.set("sort", sort);

    const search = params.toString();
    rememberListSearch("/members", search);
    window.history.replaceState(
      null,
      "",
      search ? `?${search}` : window.location.pathname,
    );
  }, [query, sector, status, sorting]);

  const { data: members = emptyMembers, isError } = useQuery({
    queryKey: ["members"],
    queryFn: () => getMembers(),
  });

  const { data: sectors = emptySectors } = useQuery({
    queryKey: ["sectors"],
    queryFn: () => getSectors(),
  });

  const sectorItems = useMemo(
    () => [
      { value: null as number | null, label: "Tüm sektörler" },
      ...sectors.map((s) => ({ value: s.id, label: s.name })),
    ],
    [sectors],
  );

  const candidateCount = useMemo(
    () => members.filter((member) => member.status === "candidate").length,
    [members],
  );

  const statusItems = useMemo(
    () =>
      STATUS_ITEMS.map((item) =>
        item.value === "candidate" && candidateCount > 0
          ? { ...item, label: `${item.label} (${candidateCount})` }
          : item,
      ),
    [candidateCount],
  );

  const changeStatus = (next: StatusFilter) => {
    // a sort the user didn't choose follows the filter
    if (serializeSort(sorting, status) === null)
      setSorting(defaultSorting(next));
    setStatus(next);
  };

  const searchIndex = useMemo(
    () =>
      members.map((member) => ({
        member,
        text: foldTr(
          [
            member.name,
            member.company?.title,
            member.mobilePhone,
            // lets "5321234567" match "0532 123 45 67"
            member.mobilePhone?.replace(/\D/g, ""),
            member.email,
          ]
            .filter(Boolean)
            .join(" "),
        ),
      })),
    [members],
  );

  const filteredMembers = useMemo(() => {
    const needle = foldTr(query.trim());
    return searchIndex
      .filter(
        ({ member, text }) =>
          matchesStatus(member, status) &&
          (!sector || member.company?.sectorId === sector) &&
          (!needle || text.includes(needle)),
      )
      .map(({ member }) => member);
  }, [searchIndex, query, sector, status]);

  const [columnVisibility, setColumnVisibility] = usePersistedColumnVisibility(
    "members-v2",
    DEFAULT_COLUMN_VISIBILITY,
    savedColumnVisibility,
  );

  const applicationView = isApplicationStatus(status);

  const table = useTable({
    features,
    columns,
    data: filteredMembers,
    getRowId: (member) => String(member.id),
    state: {
      sorting,
      columnVisibility: applicationView
        ? APPLICATION_COLUMN_VISIBILITY
        : columnVisibility,
    },
    onSortingChange: setSorting,
    onColumnVisibilityChange: setColumnVisibility,
    enableSortingRemoval: false,
  });

  const rows = table.getRowModel().rows;
  const columnCount = table.getVisibleLeafColumns().length;

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative w-full max-w-sm">
          <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Ad, firma, telefon veya e-posta ara"
            aria-label="Üye ara"
            className="bg-card pl-8"
          />
        </div>
        <Select items={sectorItems} value={sector} onValueChange={setSector}>
          <SelectTrigger aria-label="Sektör" className="min-w-44 bg-card">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {sectorItems.map((item) => (
              <SelectItem key={item.value ?? "all"} value={item.value}>
                {item.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select
          items={statusItems}
          value={status}
          onValueChange={(value) => changeStatus(value ?? "active")}
        >
          <SelectTrigger aria-label="Durum" className="min-w-36 bg-card">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {statusItems.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                {item.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <span className="ml-auto text-sm text-muted-foreground">
          {filteredMembers.length === members.length
            ? `${members.length} üye`
            : `${filteredMembers.length} / ${members.length} üye`}
        </span>
        {/* the application views show a fixed set of columns */}
        {!applicationView && (
          <ColumnToggle columns={table.getAllLeafColumns()} />
        )}
        {/* every listed member, in the list's order, with all their data
            (not just the visible columns); the browser saves the file */}
        <form method="post" action={MEMBERS_EXPORT_URL}>
          <input
            type="hidden"
            name="ids"
            value={rows.map((row) => row.original.id).join(",")}
          />
          {/* styled exactly like the other pages' "Excel'e aktar" links */}
          <button
            type="submit"
            disabled={rows.length === 0}
            className={buttonVariants({ variant: "outline" })}
          >
            <FileSpreadsheet />
            Excel'e aktar
          </button>
        </form>
        <Link href="/members/new" className={buttonVariants()}>
          <Plus />
          Üye Ekle
        </Link>
      </div>

      {/* The table scrolls inside its own box so the header can stay sticky */}
      <div className="overflow-hidden rounded-lg border bg-card [&_[data-slot=table-container]]:max-h-[calc(100svh-9.5rem)]">
        <Table>
          <SortableTableHeader headerGroups={table.getHeaderGroups()} />
          <TableBody>
            {rows.map((row) => (
              <TableRow key={row.id}>
                {row.getVisibleCells().map((cell) => (
                  <TableCell key={cell.id}>
                    <table.FlexRender cell={cell} />
                  </TableCell>
                ))}
              </TableRow>
            ))}

            {rows.length === 0 && (
              <TableRow className="hover:bg-transparent">
                <TableCell
                  colSpan={columnCount}
                  className="py-10 text-center text-muted-foreground"
                >
                  {isError
                    ? "Üyeler yüklenirken bir hata oluştu."
                    : members.length === 0
                      ? "Henüz üye eklenmemiş."
                      : "Aramanızla eşleşen üye bulunamadı."}
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}
