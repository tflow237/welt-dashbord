const BYTES_PER_GB = 1024 ** 3;

function parseQuotaGb(value) {
  if (value == null || String(value).trim() === '') return null;
  const quotaGb = Number(value);
  if (!Number.isSafeInteger(quotaGb) || quotaGb < 1) {
    throw new Error('Le quota XUI doit être un nombre entier de Go supérieur à zéro.');
  }
  if (!Number.isSafeInteger(quotaGb * BYTES_PER_GB)) {
    throw new Error('Le quota dépasse la capacité prise en charge par 3x-ui.');
  }
  return quotaGb;
}

function quotaGbToBytes(quotaGb) {
  if (quotaGb == null) return 0;
  if (!Number.isSafeInteger(quotaGb) || quotaGb < 1 ||
      !Number.isSafeInteger(quotaGb * BYTES_PER_GB)) {
    throw new Error('Le quota dépasse la capacité prise en charge par 3x-ui.');
  }
  return quotaGb * BYTES_PER_GB;
}

function quotaBytesToGb(quotaBytes) {
  const bytes = Number(quotaBytes);
  if (!Number.isSafeInteger(bytes) || bytes < 0) {
    throw new Error('Quota invalide reçu de 3x-ui.');
  }
  return bytes === 0 ? null : bytes / BYTES_PER_GB;
}

function needsQuotaUnitRepair(remoteQuota, localQuotaGb) {
  return Number.isSafeInteger(localQuotaGb) && localQuotaGb > 0 &&
    Number(remoteQuota) === localQuotaGb;
}

module.exports = {
  BYTES_PER_GB,
  parseQuotaGb,
  quotaGbToBytes,
  quotaBytesToGb,
  needsQuotaUnitRepair
};
