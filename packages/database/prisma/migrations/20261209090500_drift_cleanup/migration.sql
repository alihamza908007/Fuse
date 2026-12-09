-- DropIndex
DROP INDEX "MemoryChunk_embedding_hnsw_idx";

-- DropIndex
DROP INDEX "MemoryChunk_search_vector_idx";

-- AlterTable
ALTER TABLE "MemoryChunk" ALTER COLUMN "headingPath" DROP DEFAULT;

-- AlterTable
ALTER TABLE "MemoryChunk" ALTER COLUMN "search_vector" DROP EXPRESSION;
