import { useEffect, useMemo, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import { motion } from "framer-motion";
import { openDB } from "idb";
import { toPng } from "html-to-image";
import { jsPDF } from "jspdf";

type Theme = "light" | "dark" | "system";

type OvertimeEntry = {
  id: string;
  date: string;
  startTime: string;
  endTime: string;
  manualHours: string;
  hours: number;
  rate: number;
  note: string;
  createdAt: number;
};

type Settings = {
  companyName: string;
  defaultRate: number;
  monthlyGoal: number;
  theme: Theme;
};

type FilterMode = "all" | "withNote" | "last7";

type BeforeInstallPromptEvent = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform: string }>;
};

const DB_NAME = "overtime-bd-db";
const STORE_NAME = "app-kv";

const defaultSettings: Settings = {
  companyName: "Your Company Ltd.",
  defaultRate: 150,
  monthlyGoal: 60,
  theme: "system",
};

const formatCurrency = (value: number) =>
  new Intl.NumberFormat("bn-BD", {
    style: "currency",
    currency: "BDT",
    maximumFractionDigits: 2,
  }).format(value);

const formatHours = (value: number) => `${value.toFixed(2)} hrs`;

const monthLabel = (monthKey: string) => {
  const [y, m] = monthKey.split("-").map(Number);
  return new Date(y, (m || 1) - 1, 1).toLocaleDateString("en-GB", {
    month: "long",
    year: "numeric",
  });
};

const today = new Date().toISOString().slice(0, 10);
const thisMonth = new Date().toISOString().slice(0, 7);

const calculateHours = (startTime: string, endTime: string) => {
  if (!startTime || !endTime) return 0;
  const [sh, sm] = startTime.split(":").map(Number);
  const [eh, em] = endTime.split(":").map(Number);
  if ([sh, sm, eh, em].some((x) => Number.isNaN(x))) return 0;
  let start = sh * 60 + sm;
  let end = eh * 60 + em;
  if (end < start) end += 24 * 60;
  return Math.max(0, (end - start) / 60);
};

async function readKV<T>(key: string): Promise<T | undefined> {
  if (!window.indexedDB) {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : undefined;
  }
  const db = await openDB(DB_NAME, 1, {
    upgrade(database) {
      if (!database.objectStoreNames.contains(STORE_NAME)) {
        database.createObjectStore(STORE_NAME);
      }
    },
  });
  return (await db.get(STORE_NAME, key)) as T | undefined;
}

async function writeKV<T>(key: string, value: T) {
  if (!window.indexedDB) {
    localStorage.setItem(key, JSON.stringify(value));
    return;
  }
  const db = await openDB(DB_NAME, 1, {
    upgrade(database) {
      if (!database.objectStoreNames.contains(STORE_NAME)) {
        database.createObjectStore(STORE_NAME);
      }
    },
  });
  await db.put(STORE_NAME, value, key);
}

export default function App() {
  const [entries, setEntries] = useState<OvertimeEntry[]>([]);
  const [settings, setSettings] = useState<Settings>(defaultSettings);
  const [selectedMonth, setSelectedMonth] = useState(thisMonth);
  const [search, setSearch] = useState("");
  const [filterMode, setFilterMode] = useState<FilterMode>("all");
  const [isLoaded, setIsLoaded] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [installPromptEvent, setInstallPromptEvent] = useState<BeforeInstallPromptEvent | null>(null);
  const [isInstalled, setIsInstalled] = useState(false);
  const [isMobileBrowser, setIsMobileBrowser] = useState(false);

  const [form, setForm] = useState({
    date: today,
    startTime: "",
    endTime: "",
    manualHours: "",
    rate: String(defaultSettings.defaultRate),
    note: "",
  });

  const reportRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const setupInstallState = () => {
      const standalone = window.matchMedia("(display-mode: standalone)").matches;
      const iosStandalone = "standalone" in window.navigator && (window.navigator as Navigator & { standalone?: boolean }).standalone;
      setIsInstalled(Boolean(standalone || iosStandalone));
      setIsMobileBrowser(/Android|iPhone|iPad|iPod/i.test(navigator.userAgent));
    };

    setupInstallState();

    const onBeforeInstallPrompt = (event: Event) => {
      event.preventDefault();
      setInstallPromptEvent(event as BeforeInstallPromptEvent);
    };

    const onInstalled = () => {
      setInstallPromptEvent(null);
      setIsInstalled(true);
    };

    window.addEventListener("beforeinstallprompt", onBeforeInstallPrompt);
    window.addEventListener("appinstalled", onInstalled);

    return () => {
      window.removeEventListener("beforeinstallprompt", onBeforeInstallPrompt);
      window.removeEventListener("appinstalled", onInstalled);
    };
  }, []);

  useEffect(() => {
    const init = async () => {
      const [savedEntries, savedSettings] = await Promise.all([
        readKV<OvertimeEntry[]>("entries"),
        readKV<Settings>("settings"),
      ]);
      setEntries(savedEntries ?? []);
      const nextSettings = savedSettings ?? defaultSettings;
      setSettings(nextSettings);
      setForm((prev) => ({ ...prev, rate: String(nextSettings.defaultRate) }));
      setIsLoaded(true);
    };
    void init();
  }, []);

  useEffect(() => {
    if (!isLoaded) return;
    void writeKV("entries", entries);
  }, [entries, isLoaded]);

  useEffect(() => {
    if (!isLoaded) return;
    void writeKV("settings", settings);
  }, [settings, isLoaded]);

  useEffect(() => {
    const root = document.documentElement;
    const resolvedDark =
      settings.theme === "dark" ||
      (settings.theme === "system" && window.matchMedia("(prefers-color-scheme: dark)").matches);
    root.classList.toggle("dark", resolvedDark);
  }, [settings.theme]);

  const entriesThisMonth = useMemo(
    () => entries.filter((entry) => entry.date.startsWith(selectedMonth)),
    [entries, selectedMonth]
  );

  const sortedEntries = useMemo(
    () => [...entriesThisMonth].sort((a, b) => b.date.localeCompare(a.date) || b.createdAt - a.createdAt),
    [entriesThisMonth]
  );

  const filteredEntries = useMemo(() => {
    const keyword = search.trim().toLowerCase();
    const now = new Date();
    return sortedEntries.filter((entry) => {
      const matchesText =
        !keyword ||
        entry.note.toLowerCase().includes(keyword) ||
        entry.date.includes(keyword) ||
        entry.hours.toFixed(2).includes(keyword);
      if (!matchesText) return false;
      if (filterMode === "withNote") return Boolean(entry.note.trim());
      if (filterMode === "last7") {
        const date = new Date(entry.date);
        const diff = (now.getTime() - date.getTime()) / (1000 * 60 * 60 * 24);
        return diff <= 7;
      }
      return true;
    });
  }, [sortedEntries, search, filterMode]);

  const totals = useMemo(() => {
    const totalHours = entriesThisMonth.reduce((sum, entry) => sum + entry.hours, 0);
    const totalAmount = entriesThisMonth.reduce((sum, entry) => sum + entry.hours * entry.rate, 0);
    const activeDays = new Set(entriesThisMonth.map((entry) => entry.date)).size;
    const avgPerDay = activeDays ? totalHours / activeDays : 0;
    return { totalHours, totalAmount, avgPerDay };
  }, [entriesThisMonth]);

  const monthlyKeys = useMemo(
    () => [...new Set(entries.map((entry) => entry.date.slice(0, 7)))].sort((a, b) => b.localeCompare(a)),
    [entries]
  );

  const lastMonthStats = useMemo(() => {
    const [year, month] = selectedMonth.split("-").map(Number);
    const lastDate = new Date(year, month - 2, 1);
    const key = `${lastDate.getFullYear()}-${String(lastDate.getMonth() + 1).padStart(2, "0")}`;
    const monthEntries = entries.filter((entry) => entry.date.startsWith(key));
    const totalHours = monthEntries.reduce((sum, entry) => sum + entry.hours, 0);
    const totalAmount = monthEntries.reduce((sum, entry) => sum + entry.hours * entry.rate, 0);
    return { key, totalHours, totalAmount };
  }, [entries, selectedMonth]);

  const progress = Math.min(100, settings.monthlyGoal > 0 ? (totals.totalHours / settings.monthlyGoal) * 100 : 0);

  const clearForm = () => {
    setForm({
      date: today,
      startTime: "",
      endTime: "",
      manualHours: "",
      rate: String(settings.defaultRate),
      note: "",
    });
    setEditingId(null);
  };

  const onSubmitEntry = (event: FormEvent) => {
    event.preventDefault();
    const parsedManual = Number.parseFloat(form.manualHours);
    const calculated = calculateHours(form.startTime, form.endTime);
    const finalHours = Number.isFinite(parsedManual) && parsedManual > 0 ? parsedManual : calculated;
    if (!form.date || finalHours <= 0) return;
    const rate = Number.parseFloat(form.rate) || settings.defaultRate;

    if (editingId) {
      setEntries((prev) =>
        prev.map((entry) =>
          entry.id === editingId
            ? {
                ...entry,
                ...form,
                hours: finalHours,
                rate,
              }
            : entry
        )
      );
    } else {
      const nextEntry: OvertimeEntry = {
        id: crypto.randomUUID(),
        date: form.date,
        startTime: form.startTime,
        endTime: form.endTime,
        manualHours: form.manualHours,
        hours: finalHours,
        rate,
        note: form.note,
        createdAt: Date.now(),
      };
      setEntries((prev) => [...prev, nextEntry]);
    }

    setSelectedMonth(form.date.slice(0, 7));
    clearForm();
  };

  const onEditEntry = (entry: OvertimeEntry) => {
    setEditingId(entry.id);
    setForm({
      date: entry.date,
      startTime: entry.startTime,
      endTime: entry.endTime,
      manualHours: entry.manualHours,
      rate: String(entry.rate),
      note: entry.note,
    });
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const onDeleteEntry = (id: string) => {
    setEntries((prev) => prev.filter((entry) => entry.id !== id));
    if (editingId === id) clearForm();
  };

  const exportJSON = () => {
    const blob = new Blob([JSON.stringify({ settings, entries }, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `overtime-bd-backup-${Date.now()}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const onImportJSON = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result)) as { settings?: Settings; entries?: OvertimeEntry[] };
        if (parsed.settings) setSettings({ ...defaultSettings, ...parsed.settings });
        if (parsed.entries) setEntries(parsed.entries);
      } catch {
        alert("Invalid backup file.");
      }
    };
    reader.readAsText(file);
    event.target.value = "";
  };

  const exportReportAsImage = async () => {
    if (!reportRef.current) return;
    const dataUrl = await toPng(reportRef.current, { pixelRatio: 2, backgroundColor: "#ffffff" });
    const link = document.createElement("a");
    link.download = `overtime-report-${selectedMonth}.png`;
    link.href = dataUrl;
    link.click();
  };

  const exportReportAsPDF = async () => {
    if (!reportRef.current) return;
    const dataUrl = await toPng(reportRef.current, { pixelRatio: 2, backgroundColor: "#ffffff" });
    const pdf = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
    const img = new Image();
    img.src = dataUrl;
    img.onload = () => {
      const pageWidth = pdf.internal.pageSize.getWidth();
      const pageHeight = pdf.internal.pageSize.getHeight();
      const imgRatio = img.width / img.height;
      const renderWidth = pageWidth - 16;
      const renderHeight = renderWidth / imgRatio;
      const fitHeight = Math.min(renderHeight, pageHeight - 16);
      pdf.addImage(dataUrl, "PNG", 8, 8, renderWidth, fitHeight);
      pdf.save(`overtime-report-${selectedMonth}.pdf`);
    };
  };

  const onInstallClick = async () => {
    if (!installPromptEvent) {
      alert("On iPhone Safari: tap Share > Add to Home Screen. On Android Chrome: tap browser menu > Install app.");
      return;
    }
    await installPromptEvent.prompt();
    await installPromptEvent.userChoice;
    setInstallPromptEvent(null);
  };

  return (
    <div className="min-h-screen bg-app text-slate-900 transition-colors dark:text-slate-100">
      <div className="mx-auto w-full max-w-5xl px-4 pb-24 pt-4 sm:px-6">
        <motion.header
          initial={{ opacity: 0, y: -16 }}
          animate={{ opacity: 1, y: 0 }}
          className="sticky top-3 z-20 mb-4 rounded-3xl border border-white/40 bg-white/65 p-4 backdrop-blur-xl dark:border-white/10 dark:bg-slate-900/65"
        >
          <div className="flex items-start justify-between gap-3">
            <div>
              <p className="text-xs font-medium tracking-[0.18em] text-slate-500 dark:text-slate-400">OVERTIME BANGLADESH</p>
              <h1 className="text-2xl font-semibold">Overtime BD</h1>
              <p className="text-sm text-slate-600 dark:text-slate-300">Track every extra hour. Generate monthly reports instantly.</p>
            </div>
            <div className="flex items-center gap-2">
              <select
                value={settings.theme}
                onChange={(event) => setSettings((prev) => ({ ...prev, theme: event.target.value as Theme }))}
                className="rounded-xl border border-slate-200/80 bg-white/80 px-2 py-1.5 text-sm dark:border-slate-700 dark:bg-slate-900"
              >
                <option value="system">System</option>
                <option value="light">Light</option>
                <option value="dark">Dark</option>
              </select>
              {!isInstalled && (installPromptEvent || isMobileBrowser) && (
                <button
                  onClick={onInstallClick}
                  className="rounded-xl bg-slate-900 px-3 py-1.5 text-sm font-medium text-white dark:bg-white dark:text-slate-900"
                >
                  {installPromptEvent ? "Install" : "How to Install"}
                </button>
              )}
            </div>
          </div>
        </motion.header>

        <section className="grid gap-3 sm:grid-cols-3">
          <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} className="rounded-2xl bg-white/75 p-4 shadow-sm ring-1 ring-slate-200/60 backdrop-blur-xl dark:bg-slate-900/70 dark:ring-slate-700/80">
            <p className="text-sm text-slate-500 dark:text-slate-400">This Month Hours</p>
            <p className="text-2xl font-semibold">{formatHours(totals.totalHours)}</p>
          </motion.div>
          <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.08 }} className="rounded-2xl bg-white/75 p-4 shadow-sm ring-1 ring-slate-200/60 backdrop-blur-xl dark:bg-slate-900/70 dark:ring-slate-700/80">
            <p className="text-sm text-slate-500 dark:text-slate-400">This Month Earnings</p>
            <p className="text-2xl font-semibold">{formatCurrency(totals.totalAmount)}</p>
          </motion.div>
          <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.16 }} className="rounded-2xl bg-white/75 p-4 shadow-sm ring-1 ring-slate-200/60 backdrop-blur-xl dark:bg-slate-900/70 dark:ring-slate-700/80">
            <p className="text-sm text-slate-500 dark:text-slate-400">Average Daily Overtime</p>
            <p className="text-2xl font-semibold">{formatHours(totals.avgPerDay)}</p>
          </motion.div>
        </section>

        <section className="mt-4 rounded-2xl bg-white/75 p-4 ring-1 ring-slate-200/60 backdrop-blur-xl dark:bg-slate-900/70 dark:ring-slate-700/80">
          <div className="mb-2 flex items-center justify-between text-sm">
            <span className="text-slate-500 dark:text-slate-400">Goal Progress ({settings.monthlyGoal} hrs)</span>
            <span className="font-medium">{progress.toFixed(0)}%</span>
          </div>
          <div className="h-2 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-slate-700">
            <motion.div
              initial={{ width: 0 }}
              animate={{ width: `${progress}%` }}
              transition={{ duration: 0.6, ease: "easeOut" }}
              className="h-full rounded-full bg-gradient-to-r from-cyan-500 to-blue-600"
            />
          </div>
          <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">
            Compared to {monthLabel(lastMonthStats.key)}: {formatHours(lastMonthStats.totalHours)} and {formatCurrency(lastMonthStats.totalAmount)}
          </p>
        </section>

        <section className="mt-4 rounded-3xl border border-slate-200/70 bg-white/80 p-4 shadow-sm backdrop-blur-xl dark:border-slate-700 dark:bg-slate-900/75">
          <h2 className="text-lg font-semibold">Daily Overtime Logging</h2>
          <form className="mt-3 grid gap-3" onSubmit={onSubmitEntry}>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="grid gap-1 text-sm">
                Date
                <input
                  type="date"
                  required
                  value={form.date}
                  onChange={(event) => setForm((prev) => ({ ...prev, date: event.target.value }))}
                  className="input"
                />
              </label>
              <label className="grid gap-1 text-sm">
                Rate (৳ / hour)
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  value={form.rate}
                  onChange={(event) => setForm((prev) => ({ ...prev, rate: event.target.value }))}
                  className="input"
                />
              </label>
            </div>
            <div className="grid gap-3 sm:grid-cols-3">
              <label className="grid gap-1 text-sm">
                Start Time
                <input
                  type="time"
                  value={form.startTime}
                  onChange={(event) => setForm((prev) => ({ ...prev, startTime: event.target.value }))}
                  className="input"
                />
              </label>
              <label className="grid gap-1 text-sm">
                End Time
                <input
                  type="time"
                  value={form.endTime}
                  onChange={(event) => setForm((prev) => ({ ...prev, endTime: event.target.value }))}
                  className="input"
                />
              </label>
              <label className="grid gap-1 text-sm">
                Manual Hours
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  value={form.manualHours}
                  onChange={(event) => setForm((prev) => ({ ...prev, manualHours: event.target.value }))}
                  className="input"
                  placeholder="Overrides time"
                />
              </label>
            </div>
            <label className="grid gap-1 text-sm">
              Note (optional)
              <textarea
                rows={2}
                value={form.note}
                onChange={(event) => setForm((prev) => ({ ...prev, note: event.target.value }))}
                className="input"
                placeholder="Project or reason for overtime"
              />
            </label>
            <div className="flex items-center justify-between">
              <p className="text-sm text-slate-500 dark:text-slate-400">
                Calculated hours: <span className="font-medium text-slate-700 dark:text-slate-100">{formatHours(Number(form.manualHours) > 0 ? Number(form.manualHours) : calculateHours(form.startTime, form.endTime))}</span>
              </p>
              <div className="flex gap-2">
                {editingId && (
                  <button type="button" onClick={clearForm} className="rounded-xl border border-slate-300 px-3 py-2 text-sm dark:border-slate-600">
                    Cancel
                  </button>
                )}
                <button type="submit" className="rounded-xl bg-slate-900 px-4 py-2 text-sm font-medium text-white dark:bg-white dark:text-slate-900">
                  {editingId ? "Update Entry" : "Save Entry"}
                </button>
              </div>
            </div>
          </form>
        </section>

        <section className="mt-4 rounded-3xl border border-slate-200/70 bg-white/80 p-4 shadow-sm backdrop-blur-xl dark:border-slate-700 dark:bg-slate-900/75">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="mr-auto text-lg font-semibold">Monthly Entries</h2>
            <select
              value={selectedMonth}
              onChange={(event) => setSelectedMonth(event.target.value)}
              className="input w-auto"
            >
              {[selectedMonth, ...monthlyKeys.filter((item) => item !== selectedMonth)].map((month) => (
                <option key={month} value={month}>
                  {monthLabel(month)}
                </option>
              ))}
            </select>
            <select value={filterMode} onChange={(event) => setFilterMode(event.target.value as FilterMode)} className="input w-auto">
              <option value="all">All</option>
              <option value="withNote">With Notes</option>
              <option value="last7">Last 7 Days</option>
            </select>
            <input
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              className="input w-full sm:w-52"
              placeholder="Search notes/date"
            />
          </div>

          <div className="mt-3 space-y-2">
            {filteredEntries.length === 0 && <p className="text-sm text-slate-500 dark:text-slate-400">No entries found for this filter.</p>}
            {filteredEntries.map((entry) => (
              <div key={entry.id} className="rounded-2xl border border-slate-200/80 p-3 dark:border-slate-700">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="font-medium">{new Date(entry.date).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" })}</p>
                    <p className="text-sm text-slate-600 dark:text-slate-300">
                      {formatHours(entry.hours)} x ৳{entry.rate.toFixed(2)} = <span className="font-semibold">{formatCurrency(entry.hours * entry.rate)}</span>
                    </p>
                    {(entry.startTime || entry.endTime) && (
                      <p className="text-xs text-slate-500 dark:text-slate-400">
                        {entry.startTime || "--:--"} to {entry.endTime || "--:--"}
                      </p>
                    )}
                    {entry.note && <p className="text-sm text-slate-600 dark:text-slate-300">{entry.note}</p>}
                  </div>
                  <div className="flex gap-2">
                    <button onClick={() => onEditEntry(entry)} className="rounded-lg border border-slate-300 px-2 py-1 text-xs dark:border-slate-600">
                      Edit
                    </button>
                    <button onClick={() => onDeleteEntry(entry.id)} className="rounded-lg border border-rose-300 px-2 py-1 text-xs text-rose-600 dark:border-rose-800 dark:text-rose-400">
                      Delete
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </section>

        <section className="mt-4 rounded-3xl border border-slate-200/70 bg-white/80 p-4 shadow-sm backdrop-blur-xl dark:border-slate-700 dark:bg-slate-900/75">
          <h2 className="text-lg font-semibold">Monthly Report</h2>
          <p className="text-sm text-slate-500 dark:text-slate-400">Ready to share with one tap as PDF or PNG.</p>
          <div className="mt-3 flex gap-2">
            <button onClick={exportReportAsPDF} className="rounded-xl bg-slate-900 px-3 py-2 text-sm text-white dark:bg-white dark:text-slate-900">
              Export PDF
            </button>
            <button onClick={exportReportAsImage} className="rounded-xl border border-slate-300 px-3 py-2 text-sm dark:border-slate-600">
              Export PNG
            </button>
          </div>

          <div ref={reportRef} className="mt-4 rounded-2xl border border-slate-200 bg-white p-4 text-slate-900">
            <h3 className="text-2xl font-bold">{settings.companyName}</h3>
            <p className="mt-1 text-sm">Overtime Report - {monthLabel(selectedMonth)}</p>
            <div className="mt-4 overflow-hidden rounded-xl border border-slate-200">
              <table className="w-full border-collapse text-sm">
                <thead className="bg-slate-100">
                  <tr>
                    <th className="border-b border-slate-200 px-3 py-2 text-left">Date</th>
                    <th className="border-b border-slate-200 px-3 py-2 text-right">Hours</th>
                    <th className="border-b border-slate-200 px-3 py-2 text-right">Rate</th>
                    <th className="border-b border-slate-200 px-3 py-2 text-right">Amount</th>
                  </tr>
                </thead>
                <tbody>
                  {sortedEntries.map((entry) => (
                    <tr key={`report-${entry.id}`}>
                      <td className="border-b border-slate-100 px-3 py-2">{entry.date}</td>
                      <td className="border-b border-slate-100 px-3 py-2 text-right">{entry.hours.toFixed(2)}</td>
                      <td className="border-b border-slate-100 px-3 py-2 text-right">৳{entry.rate.toFixed(2)}</td>
                      <td className="border-b border-slate-100 px-3 py-2 text-right">{formatCurrency(entry.hours * entry.rate)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="mt-4 grid grid-cols-2 gap-3 text-sm">
              <p>
                <span className="font-semibold">Total Hours:</span> {totals.totalHours.toFixed(2)}
              </p>
              <p className="text-right">
                <span className="font-semibold">Total Amount:</span> {formatCurrency(totals.totalAmount)}
              </p>
            </div>
          </div>
        </section>

        <section className="mt-4 rounded-3xl border border-slate-200/70 bg-white/80 p-4 shadow-sm backdrop-blur-xl dark:border-slate-700 dark:bg-slate-900/75">
          <h2 className="text-lg font-semibold">Settings and Backup</h2>
          <div className="mt-3 grid gap-3 sm:grid-cols-3">
            <label className="grid gap-1 text-sm sm:col-span-2">
              Company Name
              <input
                className="input"
                value={settings.companyName}
                onChange={(event) => setSettings((prev) => ({ ...prev, companyName: event.target.value }))}
              />
            </label>
            <label className="grid gap-1 text-sm">
              Default Rate (৳)
              <input
                className="input"
                type="number"
                min="0"
                value={settings.defaultRate}
                onChange={(event) => setSettings((prev) => ({ ...prev, defaultRate: Number(event.target.value) || 0 }))}
              />
            </label>
            <label className="grid gap-1 text-sm">
              Monthly Goal (Hours)
              <input
                className="input"
                type="number"
                min="0"
                value={settings.monthlyGoal}
                onChange={(event) => setSettings((prev) => ({ ...prev, monthlyGoal: Number(event.target.value) || 0 }))}
              />
            </label>
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            <button onClick={exportJSON} className="rounded-xl border border-slate-300 px-3 py-2 text-sm dark:border-slate-600">
              Export Backup (JSON)
            </button>
            <label className="cursor-pointer rounded-xl border border-slate-300 px-3 py-2 text-sm dark:border-slate-600">
              Import Backup
              <input type="file" accept="application/json" className="hidden" onChange={onImportJSON} />
            </label>
          </div>
        </section>

        <motion.button
          whileTap={{ scale: 0.95 }}
          animate={{ y: [0, -4, 0] }}
          transition={{ repeat: Infinity, duration: 2.8, ease: "easeInOut" }}
          onClick={() => window.scrollTo({ top: 0, behavior: "smooth" })}
          className="fixed bottom-5 right-5 rounded-full bg-gradient-to-r from-cyan-500 to-blue-600 px-4 py-3 text-sm font-semibold text-white shadow-lg"
          aria-label="Quick add overtime"
        >
          + Quick Add
        </motion.button>
      </div>
    </div>
  );
}
