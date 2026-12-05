import { MongoClient } from "mongodb";
import bcrypt from "bcryptjs";
import { createIndexes } from "@assistant/core/src/indexes";
import { createStorageProvider } from "@assistant/core/src/storage";
import { createIngestionQueue } from "@assistant/core/src/queue";
import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { ObjectId } from "mongodb";

const uri = process.env.MONGODB_URI;
if (!uri) throw new Error("MONGODB_URI is required");
const client = new MongoClient(uri);
const password = process.env.DEMO_PASSWORD ?? "RoadDemo2026!";
const demoUsers = [
  { email: "admin@demo.com", role: "admin", packages: [] },
  { email: "head@demo.com", role: "head_office", packages: [] },
  { email: "eng1@demo.com", role: "engineer", packages: ["Package 1"] },
  { email: "eng2@demo.com", role: "engineer", packages: ["Package 2"] },
] as const;

type SampleManifest = { documents: { docId: string; title: string; file: string; docType: string; issueDate: string; effectiveDate: string; package: string; pageCount: number; amends?: { docId: string; clauseNo: string; changeSummary: string } | null }[] };

async function seed() {
  await client.connect();
  const db = client.db(process.env.MONGODB_DB ?? "road_assistant");
  await createIndexes(db);
  const users = db.collection("users");
  const passwordHash = await bcrypt.hash(password, 12);
  for (const user of demoUsers) {
    await users.updateOne({ email: user.email }, { $set: { ...user, passwordHash } }, { upsert: true });
  }
  await seedSamples(db);
  console.log(`Seeded ${demoUsers.length} demo users and queued the sample corpus.`);
}

seed().catch(async error => {
  console.error("Demo user seed failed:", error instanceof Error ? error.message : "unknown error");
  await client.close();
  process.exitCode = 1;
}).finally(async () => {
  await client.close();
});

async function seedSamples(db: Awaited<ReturnType<typeof client.db>>) {
  const manifestPath = path.resolve(process.cwd(), "samples", "manifest.json");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as SampleManifest;
  const docs = db.collection("documents");
  const ids = new Map<string, string>();
  for (const sample of manifest.documents) {
    const prior = await docs.findOne({ sampleDocId: sample.docId }, { projection: { _id: 1 } });
    ids.set(sample.docId, prior ? String(prior._id) : new ObjectId().toString());
  }
  const storage = createStorageProvider();
  const queue = createIngestionQueue();
  try {
    for (const sample of manifest.documents) {
      const prior = await docs.findOne({ sampleDocId: sample.docId }, { projection: { _id: 1, status: 1, version: 1 } });
      if (prior) {
        if (sample.amends) await ensureAmendment(db, sample.docId, String(prior._id), ids.get(sample.amends.docId) ?? sample.amends.docId, sample.amends.clauseNo, sample.effectiveDate, sample.amends.changeSummary);
        const version = Number(prior.version ?? 1);
        if (prior.status === "failed") {
          await docs.updateOne({ _id: prior._id, status: "failed" }, { $set: { status: "queued", failReason: null } });
          await queue.add("ingest", { docId: String(prior._id), version }, { jobId: `${prior._id}-v${version}-seed-retry-${Date.now()}`, attempts: 1, removeOnComplete: 50, removeOnFail: 100 });
        }
        continue;
      }
      const id = ids.get(sample.docId)!;
      const pdfPath = path.resolve(process.cwd(), "samples", sample.file);
      const data = await readFile(pdfPath);
      const fileKey = `${id}/v1.pdf`;
      await storage.save(fileKey, data);
      const document = {
        _id: new ObjectId(id), docId: id, title: sample.title, docType: sample.docType, issueDate: new Date(`${sample.issueDate}T00:00:00.000Z`),
        effectiveDate: new Date(`${sample.effectiveDate}T00:00:00.000Z`), package: sample.package,
        amends: sample.amends ? { ...sample.amends, docId: ids.get(sample.amends.docId) ?? sample.amends.docId } : null,
        version: 1, status: "queued", failReason: null, fileKey, checksum: createHash("sha256").update(data).digest("hex"),
        pageCount: null, supersededBy: null, createdAt: new Date(), sample: true, sampleDocId: sample.docId,
      };
      await docs.insertOne(document);
      if (sample.amends) await ensureAmendment(db, sample.docId, id, ids.get(sample.amends.docId) ?? sample.amends.docId, sample.amends.clauseNo, sample.effectiveDate, sample.amends.changeSummary);
      await queue.add("ingest", { docId: id, version: 1 }, { jobId: `${id}-v1`, attempts: 1, removeOnComplete: 50, removeOnFail: 100 });
    }
  } finally { await queue.close(); }
}

async function ensureAmendment(db: Awaited<ReturnType<typeof client.db>>, sampleDocId: string, circularDocId: string, targetDocId: string, clauseNo: string, effectiveDate: string, changeSummary: string) {
  await db.collection("amendments").updateOne({ circularDocId }, { $setOnInsert: { circularDocId, targetDocId, clauseNo, effectiveDate: new Date(`${effectiveDate}T00:00:00.000Z`), changeSummary, sampleDocId } }, { upsert: true });
}
