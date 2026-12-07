"use client";

import {
  ChevronDown,
  Download,
  FileSpreadsheet,
  FileText,
  Loader2,
} from "lucide-react";
import { useState } from "react";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { downloadFile } from "@/lib/download-file";

type ExportUrls = { excel: string; pdf: string };

/**
 * "Dışa Aktar": a menu of the Excel and PDF downloads. The page fetches the
 * file itself, so the button says "Hazırlanıyor…" and can't be pressed again
 * until it arrives (a long list's PDFs take seconds), and a refusal shows in
 * a dialog. With `postFields` it posts them (the Üyeler list sends its ids);
 * without, it's a GET.
 */
export function ExportMenu({
  urls,
  postFields,
  disabled,
}: {
  urls: ExportUrls;
  postFields?: Record<string, string>;
  disabled?: boolean;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function download(url: string) {
    setPending(true);
    try {
      await downloadFile(url, postFields);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Dosya indirilemedi");
    } finally {
      setPending(false);
    }
  }

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          disabled={disabled || pending}
          render={<Button variant="outline" />}
        >
          {pending ? <Loader2 className="animate-spin" /> : <Download />}
          {pending ? "Hazırlanıyor…" : "Dışa Aktar"}
          <ChevronDown />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-36">
          <DropdownMenuItem onClick={() => download(urls.excel)}>
            <FileSpreadsheet />
            Excel
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => download(urls.pdf)}>
            <FileText />
            PDF
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <AlertDialog
        open={error !== null}
        onOpenChange={(open) => !open && setError(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Dışa aktarılamadı</AlertDialogTitle>
            <AlertDialogDescription>{error}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Tamam</AlertDialogCancel>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
