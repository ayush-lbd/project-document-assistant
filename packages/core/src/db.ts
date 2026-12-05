import { MongoClient, type Db } from "mongodb";

const globalMongo = globalThis as typeof globalThis & { __roadMongo?: Promise<MongoClient> };
export async function getDb(): Promise<Db> {
  return (await getMongoClient()).db(process.env.MONGODB_DB ?? "road_assistant");
}

export async function getMongoClient(): Promise<MongoClient> {
  const uri = process.env.MONGODB_URI;
  if (!uri) throw new Error("MONGODB_URI is required");
  const clientPromise = globalMongo.__roadMongo ?? new MongoClient(uri).connect();
  if (process.env.NODE_ENV !== "production") globalMongo.__roadMongo = clientPromise;
  return clientPromise;
}
