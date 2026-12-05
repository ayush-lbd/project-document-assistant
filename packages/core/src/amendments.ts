import { ObjectId, type Db, type Document } from "mongodb";
import { documentAccessFilter, packageAccessFilter, type SessionUser } from "./index";

export type AmendmentRecord = { circularDocId: string; targetDocId: string; clauseNo: string; effectiveDate: Date; changeSummary: string };
export type AmendmentPassage = Document & { _id: unknown; docId: string; title?: string; page: number; pageEnd: number; clauseNo?: string | null; text: string; bbox?: number[][]; version?: number };
export type ResolvedAmendment = { original: AmendmentPassage; superseded: boolean; changeSummary?: string; effectiveDate?: Date; circulars: AmendmentPassage[] };

export async function resolveAmendments(db: Db, passages: AmendmentPassage[], user: SessionUser, asOnDate = new Date()): Promise<ResolvedAmendment[]> {
  const result: ResolvedAmendment[] = [];
  const cache = new Map<string, AmendmentPassage | null>();
  for (const original of passages) {
    if (!original.clauseNo) { result.push({ original, superseded: false, circulars: [] }); continue; }
    const circulars: AmendmentPassage[] = [];
    const visited = new Set<string>();
    let targetDocId = original.docId;
    let changeSummary: string | undefined;
    let effectiveDate: Date | undefined;
    for (let depth = 0; depth < 8; depth++) {
      const records = await db.collection<AmendmentRecord>("amendments").find({ targetDocId, clauseNo: original.clauseNo, effectiveDate: { $lte: asOnDate } }).sort({ effectiveDate: -1, circularDocId: -1 }).toArray();
      records.sort((a, b) => b.effectiveDate.getTime() - a.effectiveDate.getTime() || b.circularDocId.localeCompare(a.circularDocId));
      let next: AmendmentPassage | null = null;
      let nextRecord: AmendmentRecord | undefined;
      for (const record of records) {
        if (visited.has(record.circularDocId)) continue;
        const cached = cache.get(record.circularDocId);
        if (cached !== undefined) { if (cached) { next = cached; nextRecord = record; break; } continue; }
        let id: ObjectId;
        try { id = new ObjectId(record.circularDocId); } catch { cache.set(record.circularDocId, null); continue; }
        const document = await db.collection("documents").findOne({ _id: id, status: "ready", ...documentAccessFilter(user) }, { projection: { title: 1, docId: 1, package: 1, docType: 1 } });
        if (!document) { cache.set(record.circularDocId, null); continue; }
        const chunk = await db.collection("chunks").findOne({ ...packageAccessFilter(user), docId: record.circularDocId, clauseNo: original.clauseNo });
        if (!chunk) { cache.set(record.circularDocId, null); continue; }
        next = { ...chunk, docId: record.circularDocId, title: String(document.title), docType: String(document.docType), package: String(document.package) } as unknown as AmendmentPassage;
        cache.set(record.circularDocId, next);
        nextRecord = record;
        break;
      }
      if (!next || !nextRecord) break;
      visited.add(nextRecord.circularDocId);
      circulars.push(next);
      changeSummary = nextRecord.changeSummary;
      effectiveDate = nextRecord.effectiveDate;
      targetDocId = nextRecord.circularDocId;
    }
    result.push({ original, superseded: circulars.length > 0, ...(changeSummary ? { changeSummary } : {}), ...(effectiveDate ? { effectiveDate } : {}), circulars });
  }
  return result;
}

