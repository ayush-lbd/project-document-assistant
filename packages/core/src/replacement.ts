import { type ClientSession, type Db, type MongoClient, type ObjectId } from "mongodb";

export type ReplacementActivation = {
  documentId: ObjectId;
  chunkDocId: string;
  oldVersion: number;
  newVersion: number;
  oldFileKey: string;
  oldChecksum: string;
  newFileKey: string;
  newChecksum: string;
  pageCount: number;
};

export async function activateReplacement(db: Db, mongo: MongoClient, replacement: ReplacementActivation) {
  const session: ClientSession = mongo.startSession();
  try {
    await session.withTransaction(async () => {
      await db.collection("chunks").updateMany({ docId: replacement.chunkDocId, version: replacement.oldVersion, active: true }, { $set: { active: false } }, { session });
      await db.collection("chunks").deleteMany({ docId: replacement.chunkDocId, version: replacement.oldVersion }, { session });
      await db.collection("chunks").updateMany({ docId: replacement.chunkDocId, version: replacement.newVersion, active: false }, { $set: { active: true } }, { session });
      const docs = db.collection<{ _id: ObjectId; pendingVersion: number; versions?: { version: number; fileKey: string; checksum: string; retainedAt: Date }[] }>("documents");
      const updated = await docs.updateOne({ _id: replacement.documentId, pendingVersion: replacement.newVersion }, {
        $set: { version: replacement.newVersion, fileKey: replacement.newFileKey, checksum: replacement.newChecksum, status: "ready", failReason: null, pageCount: replacement.pageCount, indexedAt: new Date() },
        $push: { versions: { version: replacement.oldVersion, fileKey: replacement.oldFileKey, checksum: replacement.oldChecksum, retainedAt: new Date() } },
        $unset: { pendingVersion: "", pendingFileKey: "", pendingChecksum: "", replacementRequestedAt: "", failedAt: "" },
      }, { session });
      if (updated.matchedCount !== 1) throw new Error("Replacement version changed before activation");
    });
  } finally { await session.endSession(); }
}
