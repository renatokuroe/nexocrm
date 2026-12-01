-- AlterTable
ALTER TABLE `calls` ADD COLUMN `threecplusCallId` VARCHAR(191) NULL;

-- CreateIndex
CREATE INDEX `calls_userId_createdAt_idx` ON `calls`(`userId`, `createdAt`);

