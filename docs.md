# How To Guide

## Setup

1. Install dependencies:
   ```bash
   npm install
   ```

2. Get your session cookie:
   - Log into rawpixel.com
   - Open browser dev tools (F12) → Application → Cookies
   - Copy the `SSESS77...` cookie (name=value format)
   - Paste it in `index.js` at `SESSION_COOKIE`

## Usage

### NPM Scripts

```bash
npm start          # Run the interactive downloader (no auto-sync)
npm run dry-run    # Preview without downloading (limited sync)
npm run sync       # Continue syncing where left off
npm run resync     # Full resync (clears images first - destructive)
```

### Direct Commands

```bash
node index.js            # Normal mode
node index.js --dry-run  # Preview mode
node cache.js            # Continue sync
node cache.js resync     # Full resync
```

### First Run

On first run, the tool will:
1. Show "Cache has never been synced"
2. Prompt you to sync - this fetches all boards/topics from the API
3. Build the local SQLite database

This takes a while initially but subsequent runs are fast.

### Interactive Flow

1. **Last sync check** - Shows when cache was last synced, asks if you want to sync
2. **Cookie validation** - Verifies your session is valid
3. **Download path** - Choose where to save images
4. **Naming preference** - ID only or descriptive filenames
5. **Collection selection** - Pick boards/topics to download from
6. **Image selection** - Pick specific images or set a limit
7. **Download** - Fetches and saves the images

### Selection Options

At the collection selection screen:
- `>>> Select ALL collections <<<` - Download from everything
- `>>> Search collections <<<` - Filter by name or ID
- `>>> Search all CC0 images <<<` - Search image titles/keywords/IDs
- `[U] Uncategorized` - Images not in any curated collection
- `[B]` prefix = Board
- `[T]` prefix = Topic

### Search Features

Search supports partial matching on:
- Collection/image titles
- Collection/image IDs (useful for finding specific items)

### Uncategorized Images

Some CC0 images exist only in generic collections (Public Domain, CC0, Creative Commons) but not in any curated board or topic. These appear in the special "Uncategorized" collection, letting you access all CC0 content.

### Filename Formats

- **ID only**: `id-8920650.jpeg`
- **Descriptive**: `id-8920650-free-photo-image-nurse.jpeg`

### Dry Run Mode

When using `--dry-run` or `npm run dry-run`:
- Sync is limited to 10 boards and 10 topics (for quick testing)
- No files are downloaded
- A report is generated showing what would be downloaded/skipped

## Cache Management

### Regular Sync

The `npm start` command shows when you last synced and asks if you want to sync:
- Fetches board/topic lists from API
- Compares against cached data
- Only re-syncs collections that have changed or are missing images
- Deduplicates any duplicate entries from API

### Continue Interrupted Sync

If a sync crashes or is interrupted:
```bash
npm run sync
```

This will:
- Check which collections are missing images
- Only sync those (skips completed ones)
- Safe to run multiple times

### API Limit (100k images)

The rawpixel API has a hard limit of 100,000 images per collection query (100 items/page × 1000 pages max). Collections like "Public Domain" report 1M+ images but only 100k are accessible via the API. There is currently no workaround for this limitation.

### Full Resync (Destructive)

To completely rebuild the image cache from scratch:
```bash
npm run resync
```

**Warning**: This clears all cached images first. Only use if the cache is corrupted.

## Migration (One-Time)

If you have existing data from an older version:
```bash
node migrate.js
```

This will:
1. Read data from old cache files
2. Import into the new SQLite database
3. Rename old files with `.old` extension
4. Preserve all your existing data

## Troubleshooting

### Invalid Session Cookie

If downloads fail, your session may have expired:
1. Log into rawpixel.com again
2. Get a fresh `SSESS77...` cookie
3. Update `SESSION_COOKIE` in `index.js`

### Missing Collections

If a board/topic doesn't appear:
- It may not have any CC0 images
- It may be a format/style collection (filtered out)
- Try searching for it directly with "Search all CC0 images"

### Sync Seems Stuck

The sync processes thousands of collections. If it seems stuck:
- Check if progress numbers are changing
- Large collections can take time to fetch
- You can safely Ctrl+C and resume later with `npm run sync`

### Duplicate Collections Showing

If you see collections being processed twice, the API may be returning duplicates. This is now automatically handled - duplicates are removed before syncing.

## Output Structure

Downloaded images are organized by collection:
```
{download_path}/
  {collection_name}/
    id-{image_id}.jpeg
    id-{image_id}-{slug}.jpeg  (if descriptive naming)
```

## Cache Statistics

After sync, the tool displays:
- Total boards and topics cached
- Total images and CC0 images count
- Images appearing in multiple boards
- Images appearing in multiple topics
- Images appearing in both boards and topics
