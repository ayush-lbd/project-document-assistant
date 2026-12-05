import { MongoClient } from "mongodb";

const uri = process.env.MONGODB_URI;
const database = process.env.MONGODB_DB;

if (!uri || !database) {
  console.error("Set MONGODB_URI and MONGODB_DB in .env first.");
  process.exit(1);
}

const client = new MongoClient(uri, { serverSelectionTimeoutMS: 10_000 });

try {
  await client.connect();
  const db = client.db(database);
  await db.command({ ping: 1 });
  const [users, documents, chunks, statuses, processingDocuments, readySamples] = await Promise.all([
    db.collection("users").countDocuments(),
    db.collection("documents").countDocuments(),
    db.collection("chunks").countDocuments(),
    db.collection("documents").aggregate([{ $group: { _id: "$status", count: { $sum: 1 } } }]).toArray(),
    db.collection("documents").find({ status: "processing" }, { projection: { title: 1, sampleDocId: 1 } }).toArray(),
    db.collection("documents").find({ status: "ready", sample: true }, { projection: { sampleDocId: 1 } }).toArray(),
  ]);
  const target = uri.includes(".mongodb.net") ? "MongoDB Atlas" : "MongoDB (URI is not an obvious Atlas hostname)";
  console.log(`Connection successful: ${target}; database ${database}; users=${users}; documents=${documents}; chunks=${chunks}; statuses=${JSON.stringify(statuses)}; ready=${JSON.stringify(readySamples.map(doc => doc.sampleDocId))}; processing=${JSON.stringify(processingDocuments.map(doc => doc.sampleDocId ?? doc.title))}.`);
} catch (error) {
  const message = String(error?.message ?? "");
  const code = error?.cause?.code ?? error?.code ?? message.match(/\b(EAI_AGAIN|ENOTFOUND|ETIMEDOUT|ECONNREFUSED|ECONNRESET|AuthenticationFailed)\b/)?.[1];
  console.error(`MongoDB connection failed${code ? ` (${code})` : ` (${error?.name ?? "unknown error"})`}.`);
  process.exitCode = 1;
} finally {
  await client.close().catch(() => undefined);
}
