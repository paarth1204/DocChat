import { MongoClient } from "mongodb";

/** Drops the per-run test database afterwards. */
export default async function () {
  return async () => {
    const uri = process.env.MONGODB_URI ?? "mongodb://localhost:27017/?directConnection=true";
    const client = await new MongoClient(uri).connect();
    const dbs = await client.db().admin().listDatabases();
    for (const d of dbs.databases) {
      if (d.name.startsWith("docchat_test_")) await client.db(d.name).dropDatabase();
    }
    await client.close();
  };
}
