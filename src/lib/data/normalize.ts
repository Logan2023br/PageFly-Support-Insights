import { FIELDS, FIELD_BY_KEY, MOODS, issueArea, type FieldDef, type Mood, type Role } from "@/lib/schema/fields";
import { parseBool, parseDuration, parseList, parseNumber, parseVnDateTime, vnDayKey } from "./parse";
import type { DataIssue, Handler, IssueItem, ReviewAskedStatus, Ticket } from "./types";
import { buildNameMap, type NameMerge } from "./names";
import { actionReasons } from "./attention";

const MOOD_RANK: Record<Mood, number> = { Excited: 5, Happy: 4, Neutral: 3, Worried: 2, Frustrated: 1, Angry: 0 };

export interface HeaderMap {
  /** chỉ số cột -> key trong hợp đồng */
  columns: Map<number, string>;
  /** Cột "ts" của sheet cũ (tên TS) — dùng khi sheet chưa có name_pic / role_pic. */
  legacyTsColumn: number | null;
  unknown: string[];
  missing: string[];
}

const norm = (s: string) => s.trim().toLowerCase();

export function mapHeaders(header: string[]): HeaderMap {
  const lookup = new Map<string, string>();
  for (const f of FIELDS) {
    lookup.set(norm(f.key), f.key);
    for (const a of f.headerAliases ?? []) lookup.set(norm(a), f.key);
  }
  const columns = new Map<number, string>();
  const unknown: string[] = [];
  const seen = new Set<string>();
  let legacyTsColumn: number | null = null;
  header.forEach((h, i) => {
    if (!h?.trim()) return;
    if (norm(h) === "ts") {
      legacyTsColumn = i;
      return;
    }
    const key = lookup.get(norm(h));
    // Cột tên mới thắng cột alias cũ nếu sheet có cả hai.
    if (key && (!seen.has(key) || norm(h) === key)) {
      if (seen.has(key)) for (const [idx, k] of columns) if (k === key) columns.delete(idx);
      columns.set(i, key);
      seen.add(key);
    } else if (!key) unknown.push(h.trim());
  });
  // mood_label_cx suy ra được từ mood đầu→cuối nên không tính là thiếu.
  if (seen.has("mood_label_cx_end_to_end")) seen.add("mood_label_cx");
  const missing = FIELDS.filter((f) => !seen.has(f.key)).map((f) => f.key);
  return { columns, legacyTsColumn, unknown, missing };
}

/** dev_tag_status cho biết tag Dev đã gỡ (đã fix): "Dev tag removed…" hoặc "Dev issue resolved at…". */
/** Hậu tố gắn sau resolution gốc khi tag Dev đã gỡ, vd "Đợi TS check · Resolved". */
export const DEV_FIXED_SUFFIX = " · Resolved";
export const isDevFixed = (status: string | null | undefined): boolean => /^\s*dev (tag removed|issue resolved)/i.test(status ?? "");

/** Tách issues_all ("Category: tóm tắt [trạng thái] | ...") thành từng issue; thiếu thì dùng category_issue + issue_summary. */
export function parseIssues(t: Pick<Ticket, "issues_all" | "category_issue" | "issue_summary">, id: string): IssueItem[] {
  const parts = (t.issues_all ?? "")
    .split(/\s*\|\s*/)
    .map((x) => x.trim())
    .filter(Boolean);
  if (!parts.length) return t.issue_summary ? [{ key: `${id}#0`, category: t.category_issue, summary: t.issue_summary, status: null, legacy: true }] : [];
  return parts.map((part, i) => {
    const status = part.match(/\[([^\]]+)\]\s*$/)?.[1]?.trim() ?? null;
    const body = part.replace(/\[[^\]]+\]\s*$/, "").trim();
    const colon = body.indexOf(":");
    const rawCat = colon > 0 ? body.slice(0, colon).trim() : null;
    const cat = rawCat ? canonicalEnum(FIELD_BY_KEY.category_issue, rawCat).value : t.category_issue;
    return { key: `${id}#${i}`, category: cat, summary: colon > 0 ? body.slice(colon + 1).trim() : body, status, legacy: false };
  });
}

function canonicalEnum(def: FieldDef, raw: string): { value: string; known: boolean } {
  const v = raw.trim();
  const low = v.toLowerCase();
  const direct = def.values?.find((x) => x.toLowerCase() === low);
  if (direct) return { value: direct, known: true };
  const alias = def.valueAliases?.[low];
  if (alias) return { value: alias, known: true };
  return { value: v, known: false };
}

function toMood(raw: string | null | undefined): Mood | null {
  if (!raw) return null;
  const def = FIELD_BY_KEY.mood_label_cx;
  const { value, known } = canonicalEnum(def, raw);
  return known && (MOODS as readonly string[]).includes(value) ? (value as Mood) : null;
}

function reviewAskedStatus(raw: string | null, happy: boolean): ReviewAskedStatus {
  if (!raw) return "unknown";
  const v = raw.toLowerCase();
  // "Chưa hỏi": khách vui vẻ mà chưa hỏi = quên hỏi; khách không vui thì không phù hợp để hỏi.
  if (v.startsWith("chưa hỏi")) return happy ? "forgot" : "not_suitable";
  if (v.includes("quên")) return "forgot";
  if (v.includes("có review") || v.includes("đã review") || v.includes("review rồi") || v.includes("từ trước")) return "already";
  if (v.includes("đã hỏi") || v.includes("đã mời") || v === "yes") return "asked";
  if (v.includes("không phù hợp") || v.includes("không nên") || v === "no") return "not_suitable";
  return "unknown";
}

function stars(raw: string | null): number | null {
  if (!raw) return null;
  const m = raw.match(/([1-5])\s*(?:s\b|sao|★|stars?)/i);
  return m ? Number(m[1]) : null;
}

function isUpsell(raw: string | null): boolean {
  if (!raw) return false;
  const v = raw.trim().toLowerCase();
  if (!v || ["none", "no", "không", "khong", "-", "n/a"].includes(v)) return false;
  if (v.startsWith("không") || v.startsWith("no ") || v.startsWith("no,")) return false;
  return true;
}

function splitStore(raw: string): { name: string | null; domain: string } {
  // Cột cũ: "HER Cincinnati · her-cincinnati.myshopify.com"
  const parts = raw.split(/\s+[·|]\s+/);
  if (parts.length >= 2) return { name: parts[0].trim() || null, domain: parts[parts.length - 1].trim().toLowerCase() };
  return { name: null, domain: raw.trim().toLowerCase() };
}

export function normalizeRows(header: string[], rows: string[][]): {
  tickets: Ticket[];
  issues: DataIssue[];
  headerMap: HeaderMap;
  /** Số dòng recap bị gộp vì trùng session_id (ticket được recap nhiều lần). */
  duplicates: number;
  nameMerges: NameMerge[];
} {
  const headerMap = mapHeaders(header);
  // Một session có thể được recap nhiều lần: giữ recap mới nhất (theo recap_at_vn, hoà thì lấy dòng dưới).
  const byId = new Map<string, { ticket: Ticket; issues: DataIssue[] }>();
  let duplicates = 0;
  // Mọi tên xuất hiện trong sheet (kể cả recap cũ đã bị thay) để dựng bảng gộp tên.
  const allNames: string[] = [];

  rows.forEach((cells, idx) => {
    const rowNumber = idx + 2; // hàng 1 là header
    if (!cells || cells.every((c) => !String(c ?? "").trim())) return;

    const raw: Record<string, string> = {};
    for (const [col, key] of headerMap.columns) raw[key] = String(cells[col] ?? "").trim();

    const sessionId = raw.session_id || null;
    const id = sessionId ?? `row-${rowNumber}`;
    const rowIssues: DataIssue[] = [];
    const issue = (field: string, value: string, level: DataIssue["level"], message: string) =>
      rowIssues.push({ row: rowNumber, ticketId: id, field, value, level, message });

    const get = (key: string): string | null => (raw[key] ? raw[key] : null);

    const enumField = (key: string): string | null => {
      const v = get(key);
      if (!v) return null;
      const { value, known } = canonicalEnum(FIELD_BY_KEY[key], v);
      if (!known) issue(key, v, "warning", `Giá trị ngoài danh sách cho phép (${FIELD_BY_KEY[key].values?.join(", ")})`);
      return value;
    };
    const dateField = (key: string): number | null => {
      const v = get(key);
      if (!v) return null;
      const t = parseVnDateTime(v);
      if (t == null) issue(key, v, "warning", "Không đọc được ngày giờ");
      return t;
    };
    const durationField = (key: string): number | null => {
      const v = get(key);
      if (!v) return null;
      const d = parseDuration(v);
      if (d == null) issue(key, v, "warning", "Không đọc được khoảng thời gian (dạng ngày-giờ-phút-giây)");
      return d;
    };
    const boolField = (key: string): boolean | null => {
      const v = get(key);
      if (!v) return null;
      const b = parseBool(v);
      if (b == null) issue(key, v, "warning", "Chỉ nhận Yes / No");
      return b;
    };

    // Store: tách cột cũ "Tên · domain"
    let storeDomain = get("store_domain");
    let storeName = get("store_name");
    if (storeDomain) {
      const s = splitStore(storeDomain);
      storeDomain = s.domain;
      storeName = storeName ?? s.name;
    }

    const numField = (key: string): number | null => {
      const v = get(key);
      if (!v) return null;
      const n = parseNumber(v);
      if (n == null) issue(key, v, "warning", "Phải là số");
      return n;
    };

    const priceRaw = get("pagefly_price");
    const price = priceRaw ? parseNumber(priceRaw) : null;
    if (priceRaw && price == null) issue("pagefly_price", priceRaw, "warning", "Giá plan phải là số");

    // Sheet cũ: chưa có name_pic/role_pic nhưng có cột ts → FL (triggered_by) + TS.
    const legacyTs = headerMap.legacyTsColumn != null ? String(cells[headerMap.legacyTsColumn] ?? "").trim() : "";
    if (!raw.name_pic && !raw.role_pic) {
      const fl = raw.triggered_by;
      if (legacyTs) {
        // Ô ts có thể chứa nhiều TS ("Aasim, Logan") → mỗi người một vai trò TS.
        const tsNames = parseList(legacyTs);
        raw.name_pic = [fl, ...tsNames].filter(Boolean).join(", ");
        raw.role_pic = [...(fl ? ["FL"] : []), ...tsNames.map(() => "TS")].join(", ");
      } else if (fl) {
        raw.name_pic = fl;
        raw.role_pic = "FL";
      }
    }
    const rolesRaw = parseList(get("role_pic"));
    const roles: Role[] = [];
    for (const r of rolesRaw) {
      const { value, known } = canonicalEnum(FIELD_BY_KEY.role_pic, r);
      if (known) roles.push(value as Role);
      else issue("role_pic", r, "warning", "Vai trò chỉ gồm FL, TS, Dev");
    }

    const t: Ticket = {
      id,
      row: rowNumber,
      recap_at_vn: dateField("recap_at_vn"),
      shift: get("shift"),
      shift_lead: get("shift_lead"),
      triggered_by: get("triggered_by"),
      store_domain: storeDomain,
      store_name: storeName,
      pagefly_plan: get("pagefly_plan"),
      pagefly_price: price,
      shopify_plan: get("shopify_plan"),
      timezone: get("timezone"),
      country: get("country"),
      type_user: enumField("type_user"),
      tenure: get("tenure"),
      max_slot: /^(unlimited|không giới hạn|∞)$/i.test(get("max_slot") ?? "") ? Infinity : numField("max_slot"),
      total_pages: numField("total_pages"),
      num_pages_publish: numField("num_pages_publish"),
      num_section_publish: numField("num_section_publish"),
      discount_code: get("discount_code"),
      time_install: dateField("time_install"),
      time_uninstall: dateField("time_uninstall"),
      app_review: get("app_review"),
      app_review_content: get("app_review_content"),
      crisp_review: get("crisp_review"),
      crisp_review_content: get("crisp_review_content"),
      category_ticket: enumField("category_ticket"),
      category_issue: enumField("category_issue"),
      page_issue: enumField("page_issue"),
      issue_summary: get("issue_summary"),
      type_issue: enumField("type_issue"),
      priority: enumField("priority"),
      team_owner: enumField("team_owner"),
      escalated: boolField("escalated"),
      name_pic: parseList(get("name_pic")),
      role_pic: roles,
      time_cx_contact: dateField("time_cx_contact"),
      time_pic_reply: dateField("time_pic_reply"),
      time_pic_support_join: dateField("time_pic_support_join"),
      time_pic_solution: dateField("time_pic_solution"),
      total_time_handle_fl: durationField("total_time_handle_fl"),
      total_time_handle_ts: durationField("total_time_handle_ts"),
      total_time_handle: null,
      total_time_ticket: durationField("total_time_ticket"),
      avg_reply_time: durationField("avg_reply_time"),
      time_pic_max_reply: durationField("time_pic_max_reply"),
      root_cause: get("root_cause"),
      resolution: enumField("resolution"),
      dev_tag: boolField("dev_tag"),
      dev_tag_status: get("dev_tag_status"),
      feedback_cx_solution: enumField("feedback_cx_solution"),
      review_verdict: enumField("review_verdict"),
      review_pic: get("review_pic"),
      csat: enumField("csat"),
      mood_label_cx: enumField("mood_label_cx"),
      mood_label_cx_end_to_end: get("mood_label_cx_end_to_end"),
      review_ticket: get("review_ticket"),
      upsell_signal: get("upsell_signal"),
      churn_risk: boolField("churn_risk"),
      next_action: get("next_action"),
      issue_count: numField("issue_count"),
      issues_all: get("issues_all"),
      feedback_form: get("feedback_form"),
      session_id: sessionId,
      ticket_url: get("ticket_url"),
      review_asked: get("review_asked"),
      derived: undefined as unknown as Ticket["derived"],
    };

    for (const f of FIELDS) {
      if (f.required && !raw[f.key] && headerMap.columns.size > 0 && !headerMap.missing.includes(f.key)) {
        issue(f.key, "", "error", "Thiếu trường bắt buộc");
      }
    }
    if (t.issue_summary && t.issue_summary.length > 50) {
      issue("issue_summary", t.issue_summary, "warning", `Dài ${t.issue_summary.length} ký tự (tối đa 50)`);
    }
    if (t.time_cx_contact && t.time_pic_reply && t.time_pic_reply < t.time_cx_contact) {
      issue("time_pic_reply", raw.time_pic_reply, "warning", "Thời gian phản hồi sớm hơn lúc khách contact");
    }

    // ── Trường suy ra ──
    // "Neutral->Happy" = đổi mood; một giá trị ("happy") = mood giữ nguyên suốt ticket; "no-signal" = không đo được.
    const moodRaw = t.mood_label_cx_end_to_end ?? "";
    const noSignal = /^no[-\s]?signal$/i.test(moodRaw.trim());
    const moodPair = noSignal ? [] : moodRaw.split(/\s*(?:->|→|=>|>)\s*/);
    const moodStart = toMood(moodPair[0]) ?? null;
    const moodEnd = (moodPair.length > 1 ? toMood(moodPair[1]) : moodStart) ?? toMood(t.mood_label_cx);
    if (moodRaw && !noSignal && (!moodStart || (moodPair.length > 1 && !toMood(moodPair[1])))) {
      issue("mood_label_cx_end_to_end", moodRaw, "warning", 'Định dạng "Mood->Mood" hoặc một mood, ví dụ Neutral->Happy');
    }
    // Sheet chỉ có cột đầu→cuối: mood hiện tại = mood cuối.
    if (!t.mood_label_cx && moodEnd) t.mood_label_cx = moodEnd;

    const hasDev = roles.includes("Dev") || t.resolution === "Đợi dev check" || t.resolution === "Ticket cần dev note" || t.team_owner === "Dev" || t.dev_tag === true;
    // Tag Dev đã gỡ = Dev/TS đã fix. Recap Tool cập nhật cột này về sau (cả ngày hôm sau). Sheet giữ nguyên;
    // web hiện "Đợi TS check · Resolved" (resolution gốc + Resolved) và tính ticket là đã resolved.
    const devFixed = isDevFixed(t.dev_tag_status);
    const resolutionBeforeFix = devFixed && t.resolution !== "Đã resolved" ? t.resolution : null;
    if (devFixed) t.resolution = resolutionBeforeFix ? `${resolutionBeforeFix}${DEV_FIXED_SUFFIX}` : "Đã resolved";
    const hasTs = roles.includes("TS") || t.escalated === true;
    const handler: Handler = hasDev ? "Dev" : hasTs ? "TS" : "FL";

    t.total_time_handle = handler !== "FL" ? (t.total_time_handle_ts ?? t.total_time_handle_fl) : (t.total_time_handle_fl ?? t.total_time_handle_ts);

    const firstReplySec =
      t.time_cx_contact && t.time_pic_reply && t.time_pic_reply >= t.time_cx_contact
        ? Math.round((t.time_pic_reply - t.time_cx_contact) / 1000)
        : null;
    const supportWaitSec =
      t.time_cx_contact && t.time_pic_support_join && t.time_pic_support_join >= t.time_cx_contact
        ? Math.round((t.time_pic_support_join - t.time_cx_contact) / 1000)
        : null;

    const moodWorsened = moodStart != null && moodEnd != null && MOOD_RANK[moodEnd] < MOOD_RANK[moodStart];
    const moodImproved = moodStart != null && moodEnd != null && MOOD_RANK[moodEnd] > MOOD_RANK[moodStart];
    const appStars = stars(t.app_review);

    t.derived = {
      issues: devFixed ? parseIssues(t, id).map((x) => (x.status && x.status !== "xong" ? { ...x, status: "xong" } : x)) : parseIssues(t, id),
      // Ticket thuộc ngày khách contact (vd. contact 22h hôm trước, recap 1h sáng nay → tính hôm trước).
      at: t.time_cx_contact ?? t.recap_at_vn,
      dayKey: (t.time_cx_contact ?? t.recap_at_vn) != null ? vnDayKey((t.time_cx_contact ?? t.recap_at_vn)!) : null,
      handler,
      roles,
      firstReplySec,
      supportWaitSec,
      resolved: devFixed || t.resolution === "Đã resolved",
      devFixed,
      resolutionBeforeFix,
      moodStart,
      moodEnd,
      moodWorsened,
      moodImproved,
      issueArea: issueArea(t.category_issue),
      reviewMissed: false,
      upsell: isUpsell(t.upsell_signal),
      reviewAsked: reviewAskedStatus(t.review_asked, moodEnd === "Happy" || moodEnd === "Excited"),
      appReviewStars: appStars,
      reviewAfterSupport: /sau khi support|after support/i.test(t.app_review ?? ""),
      crispStars: stars(t.crisp_review),
      recapCount: 1,
      csatScore: (() => {
        const rawCsat = raw.csat?.trim() ?? "";
        if (/^[1-5](\.\d+)?$/.test(rawCsat)) return Number(rawCsat);
        return t.csat ? ({ "Tốt": 5, "Khá": 4, "Trung bình": 3, "Tệ": 1.5 } as Record<string, number>)[t.csat] ?? null : null;
      })(),
      attention:
        t.priority === "Urgent" ||
        t.churn_risk === true ||
        moodEnd === "Angry" ||
        moodWorsened ||
        t.feedback_cx_solution === "Tệ" ||
        t.csat === "Tệ",
    };

    t.derived.reviewMissed = t.review_verdict === "QUALIFIED" && t.derived.reviewAsked !== "asked" && t.derived.reviewAsked !== "already";
    // Urgent cũng tính là cần chú ý (sheet có cột priority).
    t.derived.attention = t.priority === "Urgent" || actionReasons(t).length > 0;

    allNames.push(...[t.triggered_by, t.shift_lead, ...t.name_pic].filter((x): x is string => !!x));
    const prev = byId.get(id);
    if (prev) {
      duplicates++;
      t.derived.recapCount = prev.ticket.derived.recapCount + 1;
      // Feedback form có thể chỉ được ghi ở 1 lần recap: giữ lại dù lần recap mới nhất để trống.
      if ((prev.ticket.recap_at_vn ?? 0) > (t.recap_at_vn ?? 0)) {
        prev.ticket.derived.recapCount = t.derived.recapCount;
        prev.ticket.feedback_form ??= t.feedback_form;
        return;
      }
      t.feedback_form ??= prev.ticket.feedback_form;
    }
    byId.set(id, { ticket: t, issues: rowIssues });
  });

  const tickets = [...byId.values()].map((e) => e.ticket).sort((a, b) => (b.recap_at_vn ?? 0) - (a.recap_at_vn ?? 0));
  const issues = [...byId.values()].flatMap((e) => e.issues).sort((a, b) => a.row - b.row);
  // Gộp tên nhân sự: mỗi người một tên hiển thị.
  const names = buildNameMap(allNames);
  for (const t of tickets) {
    if (t.triggered_by) t.triggered_by = names.canonical(t.triggered_by);
    if (t.shift_lead) t.shift_lead = names.canonical(t.shift_lead);
    t.name_pic = t.name_pic.map(names.canonical);
  }
  return { tickets, issues, headerMap, duplicates, nameMerges: names.merges };
}
