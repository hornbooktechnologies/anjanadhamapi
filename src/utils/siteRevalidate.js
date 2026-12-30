// Tell the public website to drop its cached copy after an admin change.
// Never fails the save: without it the website refreshes itself within a minute.
async function revalidateSite(tag) {
  const siteUrl = process.env.SITE_URL?.trim();
  const secret = process.env.SITE_REVALIDATE_SECRET?.trim();
  if (!siteUrl || !secret) return false;
  try {
    const response = await fetch(new URL('/api/revalidate', siteUrl), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${secret}` },
      body: JSON.stringify({ tag }),
      signal: AbortSignal.timeout(3000),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return true;
  } catch (error) {
    console.error(`Website cache refresh failed for ${tag}:`, error.message);
    return false;
  }
}

module.exports = { revalidateSite };
