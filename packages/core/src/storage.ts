import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

export interface StorageProvider {
  save(key: string, data: Buffer): Promise<void>;
  read(key: string): Promise<Buffer>;
  delete(key: string): Promise<void>;
}

function safeKey(key: string) {
  const normalized = key.replaceAll("\\", "/");
  if (normalized.startsWith("/") || normalized.split("/").some(part => part === ".." || !part)) throw new Error("Invalid storage key");
  return normalized;
}

export class LocalDiskStorage implements StorageProvider {
  constructor(private readonly root = process.env.STORAGE_PATH ?? "./storage/pdfs") {}
  private target(key: string) {
    const resolved = path.resolve(this.root, safeKey(key));
    const base = path.resolve(this.root) + path.sep;
    if (!resolved.startsWith(base)) throw new Error("Invalid storage key");
    return resolved;
  }
  async save(key: string, data: Buffer) {
    const target = this.target(key);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, data, { flag: "wx" });
  }
  async read(key: string) { return readFile(this.target(key)); }
  async delete(key: string) {
    const { unlink } = await import("node:fs/promises");
    await unlink(this.target(key)).catch(error => { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; });
  }
}

export class S3Storage implements StorageProvider {
  private clientPromise: Promise<import("@aws-sdk/client-s3").S3Client>;
  constructor() {
    this.clientPromise = import("@aws-sdk/client-s3").then(({ S3Client }) => new S3Client({
      endpoint: process.env.S3_ENDPOINT,
      region: process.env.S3_REGION ?? "auto",
      forcePathStyle: true,
      credentials: process.env.S3_ACCESS_KEY ? { accessKeyId: process.env.S3_ACCESS_KEY, secretAccessKey: process.env.S3_SECRET_KEY ?? "" } : undefined,
    }));
  }
  private async client() { return this.clientPromise; }
  private bucket() { const bucket = process.env.S3_BUCKET; if (!bucket) throw new Error("S3_BUCKET is required"); return bucket; }
  async save(key: string, data: Buffer) {
    const { PutObjectCommand } = await import("@aws-sdk/client-s3");
    await (await this.client()).send(new PutObjectCommand({ Bucket: this.bucket(), Key: safeKey(key), Body: data, ContentType: "application/pdf" }));
  }
  async read(key: string) {
    const { GetObjectCommand } = await import("@aws-sdk/client-s3");
    const response = await (await this.client()).send(new GetObjectCommand({ Bucket: this.bucket(), Key: safeKey(key) }));
    if (!response.Body) throw new Error("Stored PDF has no content");
    return Buffer.from(await response.Body.transformToByteArray());
  }
  async delete(key: string) {
    const { DeleteObjectCommand } = await import("@aws-sdk/client-s3");
    await (await this.client()).send(new DeleteObjectCommand({ Bucket: this.bucket(), Key: safeKey(key) }));
  }
}

export function createStorageProvider(): StorageProvider {
  return process.env.STORAGE_DRIVER === "s3" ? new S3Storage() : new LocalDiskStorage();
}
