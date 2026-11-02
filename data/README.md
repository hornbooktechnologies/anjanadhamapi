# Original donor register

`original-donors.json` transcribes all 41 rows from the supplied five-page
`ANJANADHAM DONOR 1 Cr Sudhi.pdf`. Its SHA-256 identifies the source document.
Gujarati names and locations are retained as manual translations. English fields
are transliterations, not additional source facts. Row 24's native-place cell
contains representatives' names; those are retained in the same field.

The register provides no donation dates or portraits, and rows 31 and 32 have no
current address. Those fields remain empty. The total is INR 3,150,043,861;
11 records qualify for the existing INR 11 crore portrait-card threshold.

Run `npm run donors:import-original` to review the import summary without changes.
Run `node scripts/importOriginalDonors.js --apply` against the intended configured
MySQL database to import. This ensures the additive schema changes, backs up
existing donors and translations to the server's temporary directory, then imports
all records and Gujarati translations in one transaction. Retain the printed
backup file with your normal database backups.

Only the exact previous fictional demonstration donor is deactivated. Other
existing donors are retained. Source references prevent duplicate imports and
preserve subsequent admin edits; an unlinked name collision aborts the transaction
for review. A deletion in admin removes that source reference too, so rerunning
the import can restore an intentionally deleted source record.

Deploy the backend and admin updates together: donation dates are now optional,
and hometowns and current addresses have separate editable fields. The public site
reads these database records on each request to `/donate`; the JSON is an import
source, never a public-page fallback.

## Original donor portraits

`donor-portraits.json` matches the five supplied posters by their printed names.
The source hash verifies each attachment. `node scripts/importDonorPortraits.js`
checks the originals in the OS temporary directory without writing anything;
`--apply` backs up the five donor records, copies each original PNG byte-for-byte
to the existing persistent profile Blob store, verifies the public copy's SHA-256,
then assigns all pending portraits and framing rectangles in one transaction.
Reruns preserve assigned photos and later admin framing edits. Failed unreferenced
uploads use the existing delayed profile-cleanup queue. Images are never in Git.

The `photo_crop` rectangle clips the original in an SVG viewport in the admin and public
site. Aspect ratios are preserved, faces are never regenerated, and poster text
is outside the visible rectangle. Replacing a photo in admin clears its old crop.

## Recreated profile portraits

The later request replaces poster crops with five newly composed, AI-assisted
upper-body portraits using the supplied faces and the existing donor background.
`donor-generation-prompts.json` records the built-in image-generation prompts and
identity/background references. `generated-donor-portraits.json` records the
reviewed outputs, hashes and UUID storage filenames. Generated PNGs are copied to
the workspace's `output/imagegen/donors/` folder, outside the application repos.

`node scripts/applyGeneratedDonorPortraits.js` validates the local outputs without
changes; `--apply` backs up the five donor records, publishes the generated files
to persistent profile storage, verifies their hashes and replaces all five
profile URLs in one transaction. It clears `photo_crop` so the complete new
portraits display, and preserves original poster assets and donor information.
An unexpected existing profile aborts instead of overwriting an admin edit.

Future admin uploads use the existing local person-cutout worker. The original
photo, default background and finished portrait are previewed together; matching
background is selected by default. This upload workflow does not generate faces
or reconstruct bodies and requires no image-generation API key.
