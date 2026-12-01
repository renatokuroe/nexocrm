-- AlterTable
ALTER TABLE `calls` ADD COLUMN `agentName` VARCHAR(191) NULL,
    ADD COLUMN `campaign` VARCHAR(191) NULL,
    ADD COLUMN `externalId` VARCHAR(191) NULL,
    ADD COLUMN `mode` VARCHAR(191) NULL,
    ADD COLUMN `provider` ENUM('API4COM', 'THREECPLUS') NOT NULL DEFAULT 'API4COM',
    ADD COLUMN `qualification` VARCHAR(191) NULL;

-- CreateIndex
CREATE UNIQUE INDEX `calls_externalId_key` ON `calls`(`externalId`);

