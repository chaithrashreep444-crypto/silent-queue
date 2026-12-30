import sqlite3 from 'sqlite3';
import { open } from 'sqlite';
import dotenv from 'dotenv';

dotenv.config();

let dbInstance = null;

export async function getDb() {
  if (dbInstance) return dbInstance;

  dbInstance = await open({
    filename: process.env.SQLITE_PATH || './database.sqlite',
    driver: sqlite3.Database,
  });

  // Enable WAL mode for high concurrency and foreign keys for integrity
  await dbInstance.exec('PRAGMA journal_mode = WAL;');
  await dbInstance.exec('PRAGMA foreign_keys = ON;');

  return dbInstance;
}