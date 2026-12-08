const { CLOUDFLARE_ACCOUNT_ID: account, CLOUDFLARE_API_TOKEN: token,
    NOTES_BACKUP_R2_BUCKET: bucket, S3_BUCKET: publicBucket } = process.env;

if (!/^[a-f0-9]{32}$/i.test(account ?? '') || !token
    || !/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket ?? '') || bucket === publicBucket) {
    throw new Error('A distinct private notes backup bucket and read-only verification access are required.');
}

async function get(suffix) {
    const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${account}/r2/buckets/${bucket}${suffix}`, {
        headers: { Authorization: `Bearer ${token}`, 'cf-r2-jurisdiction': 'default' },
        redirect: 'error',
        signal: AbortSignal.timeout(12_000),
    });
    if (!response.ok) throw new Error(`Notes backup storage verification returned HTTP ${response.status}`);
    const payload = await response.json();
    if (payload.success !== true) throw new Error('Could not verify notes backup storage');
    return payload.result;
}

const [details, managed, custom] = await Promise.all([get(''), get('/domains/managed'), get('/domains/custom')]);
if (details?.name !== bucket || details.storage_class !== 'Standard' || managed?.enabled !== false
    || !Array.isArray(custom?.domains) || custom.domains.length) {
    throw new Error('Notes backups need a Standard R2 bucket with no public endpoint.');
}
console.log('Verified dedicated Standard R2 backup storage with no public endpoints.');
