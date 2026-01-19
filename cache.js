const Database = require("better-sqlite3");
const path = require("path");
const fs = require("fs");

const CACHE_DIR = "./cache";
const DB_PATH = path.join(CACHE_DIR, "cache.db");

let db;

// ============ INITIALIZATION ============

function init() {
    if (!fs.existsSync(CACHE_DIR)) {
        fs.mkdirSync(CACHE_DIR, { recursive: true });
    }

    db = new Database(DB_PATH);
    db.pragma("journal_mode = WAL"); // Better performance

    // Create tables
    db.exec(`
        CREATE TABLE IF NOT EXISTS boards (
            entity_id INTEGER PRIMARY KEY,
            title TEXT,
            changed INTEGER,
            data JSON,
            cached_at INTEGER
        );

        CREATE TABLE IF NOT EXISTS topics (
            id INTEGER PRIMARY KEY,
            title TEXT,
            tag TEXT,
            field_flag_count INTEGER,
            data JSON,
            cached_at INTEGER
        );

        CREATE TABLE IF NOT EXISTS images (
            id INTEGER PRIMARY KEY,
            title TEXT,
            alias TEXT,
            is_cc0 INTEGER DEFAULT 0,
            data JSON,
            cached_at INTEGER
        );

        CREATE TABLE IF NOT EXISTS image_boards (
            image_id INTEGER,
            board_id INTEGER,
            PRIMARY KEY (image_id, board_id)
        );

        CREATE TABLE IF NOT EXISTS image_topics (
            image_id INTEGER,
            topic_id INTEGER,
            PRIMARY KEY (image_id, topic_id)
        );

        CREATE TABLE IF NOT EXISTS metadata (
            key TEXT PRIMARY KEY,
            value TEXT
        );

        CREATE INDEX IF NOT EXISTS idx_images_cc0 ON images(is_cc0);
        CREATE INDEX IF NOT EXISTS idx_image_boards_board ON image_boards(board_id);
        CREATE INDEX IF NOT EXISTS idx_image_topics_topic ON image_topics(topic_id);
    `);

    return getStats();
}

// ============ HELPERS ============

function randomDelay(min = 10, max = 250) {
    const ms = Math.floor(Math.random() * (max - min + 1)) + min;
    return new Promise((resolve) => setTimeout(resolve, ms));
}

// ============ METADATA ============

function getMetadata(key) {
    const row = db.prepare("SELECT value FROM metadata WHERE key = ?").get(key);
    return row ? row.value : null;
}

function setMetadata(key, value) {
    db.prepare("INSERT OR REPLACE INTO metadata (key, value) VALUES (?, ?)").run(key, String(value));
}

function getLastSyncTime() {
    const value = getMetadata("last_sync_time");
    return value ? parseInt(value, 10) : null;
}

function setLastSyncTime() {
    setMetadata("last_sync_time", Date.now());
}

function getLastSyncAgo() {
    const lastSync = getLastSyncTime();
    if (!lastSync) return null;

    const now = Date.now();
    const diff = now - lastSync;
    const days = Math.floor(diff / (1000 * 60 * 60 * 24));
    const hours = Math.floor((diff % (1000 * 60 * 60 * 24)) / (1000 * 60 * 60));

    if (days > 0) {
        return `${days} day${days !== 1 ? "s" : ""} ago`;
    } else if (hours > 0) {
        return `${hours} hour${hours !== 1 ? "s" : ""} ago`;
    } else {
        return "less than an hour ago";
    }
}

// ============ API FETCHERS ============

async function fetchAllBoards(options = {}) {
    const { dryRun = false } = options;
    let allBoards = [];
    let page = 1;
    const pageSize = dryRun ? 10 : 100;
    const maxItems = dryRun ? 10 : Infinity;

    while (true) {
        await randomDelay();
        const response = await fetch(
            `https://www.rawpixel.com/api/v1/boards?page=${page}&pagesize=${pageSize}&html=0`
        ).then((r) => r.json());

        allBoards = allBoards.concat(response.results);

        if (allBoards.length >= response.total || response.results.length < pageSize || allBoards.length >= maxItems) {
            break;
        }
        page++;
    }

    return dryRun ? allBoards.slice(0, maxItems) : allBoards;
}

async function fetchAllTopics(options = {}) {
    const { dryRun = false } = options;
    let allTopics = [];
    let page = 1;
    const pageSize = dryRun ? 10 : 100;
    const maxItems = dryRun ? 10 : Infinity;

    while (true) {
        await randomDelay();
        const response = await fetch(
            `https://www.rawpixel.com/api/v1/topics?page=${page}&pagesize=${pageSize}&html=0`
        ).then((r) => r.json());

        allTopics = allTopics.concat(response.results);

        if (allTopics.length >= response.total || response.results.length < pageSize || allTopics.length >= maxItems) {
            break;
        }
        page++;
    }

    return dryRun ? allTopics.slice(0, maxItems) : allTopics;
}

async function fetchImagesForBoard(boardId) {
    let allImages = [];
    let page = 1;
    const pageSize = 100;

    while (true) {
        await randomDelay();
        const response = await fetch(
            `https://www.rawpixel.com/api/v1/search?board=${boardId}&page=${page}&pagesize=${pageSize}&html=0`
        ).then((r) => r.json());

        allImages = allImages.concat(response.results);

        if (allImages.length >= response.total || response.results.length < pageSize) {
            break;
        }
        page++;
    }

    return allImages;
}

async function fetchImagesForTopic(tag) {
    let allImages = [];
    let page = 1;
    const pageSize = 100;

    while (true) {
        await randomDelay();
        const response = await fetch(
            `https://www.rawpixel.com/api/v1/search?tags=${encodeURIComponent(tag)}&page=${page}&pagesize=${pageSize}&html=0`
        ).then((r) => r.json());

        allImages = allImages.concat(response.results);

        if (allImages.length >= response.total || response.results.length < pageSize) {
            break;
        }
        page++;
    }

    return allImages;
}

// ============ CACHE OPERATIONS ============

function getCachedBoard(entityId) {
    const row = db.prepare("SELECT * FROM boards WHERE entity_id = ?").get(entityId);
    if (row && row.data) {
        return { ...JSON.parse(row.data), entity_id: row.entity_id, changed: row.changed };
    }
    return row;
}

function getCachedTopic(id) {
    const row = db.prepare("SELECT * FROM topics WHERE id = ?").get(id);
    if (row && row.data) {
        return { ...JSON.parse(row.data), id: row.id, field_flag_count: row.field_flag_count };
    }
    return row;
}

function upsertBoard(board) {
    const stmt = db.prepare(`
        INSERT OR REPLACE INTO boards (entity_id, title, changed, data, cached_at)
        VALUES (?, ?, ?, ?, ?)
    `);
    stmt.run(board.entity_id, board.title, board.changed, JSON.stringify(board), Date.now());
}

function upsertTopic(topic) {
    const stmt = db.prepare(`
        INSERT OR REPLACE INTO topics (id, title, tag, field_flag_count, data, cached_at)
        VALUES (?, ?, ?, ?, ?, ?)
    `);
    stmt.run(topic.id, topic.title, topic.tag, topic.field_flag_count, JSON.stringify(topic), Date.now());
}

function upsertImage(image, sourceType, sourceId) {
    const existing = db.prepare("SELECT id FROM images WHERE id = ?").get(image.id);
    const isCC0 = image.metadata?.isCC0License ? 1 : 0;

    if (existing) {
        // Image exists - just add the relationship
        if (sourceType === "board") {
            db.prepare("INSERT OR IGNORE INTO image_boards (image_id, board_id) VALUES (?, ?)").run(image.id, sourceId);
        } else if (sourceType === "topic") {
            db.prepare("INSERT OR IGNORE INTO image_topics (image_id, topic_id) VALUES (?, ?)").run(image.id, sourceId);
        }
        return { updated: true, new: false };
    } else {
        // New image
        db.prepare(`
            INSERT INTO images (id, title, alias, is_cc0, data, cached_at)
            VALUES (?, ?, ?, ?, ?, ?)
        `).run(image.id, image.metadata?.title || image.title, image.alias, isCC0, JSON.stringify(image), Date.now());

        if (sourceType === "board") {
            db.prepare("INSERT OR IGNORE INTO image_boards (image_id, board_id) VALUES (?, ?)").run(image.id, sourceId);
        } else if (sourceType === "topic") {
            db.prepare("INSERT OR IGNORE INTO image_topics (image_id, topic_id) VALUES (?, ?)").run(image.id, sourceId);
        }
        return { updated: false, new: true };
    }
}

function getBoardImageCount(boardId) {
    const row = db.prepare("SELECT COUNT(*) as count FROM image_boards WHERE board_id = ?").get(boardId);
    return row.count;
}

function getTopicImageCount(topicId) {
    const row = db.prepare("SELECT COUNT(*) as count FROM image_topics WHERE topic_id = ?").get(topicId);
    return row.count;
}

// ============ SYNC LOGIC ============

async function syncBoardImages(board) {
    const images = await fetchImagesForBoard(board.entity_id);

    let newCount = 0;
    let updatedCount = 0;

    const insertMany = db.transaction(() => {
        for (const image of images) {
            const result = upsertImage(image, "board", board.entity_id);
            if (result.new) newCount++;
            if (result.updated) updatedCount++;
        }
    });
    insertMany();

    return { total: images.length, new: newCount, updated: updatedCount };
}

// Uncategorized source topics - these are synced but images only in these
// topics (and no curated topics) appear in the "Uncategorized" virtual collection
const UNCATEGORIZED_TOPICS = [
    "Public Domain",
    "Public Domain Photos",
    "CC0",
    "Creative Commons",
];

// Topics to skip (non-curated format/style collections)
// We only want curated topics: by Artist, Source, or Real Subject
const SKIP_TOPICS = [
    // Generic/catch-all (skip entirely - different from UNCATEGORIZED which are synced)
    "Photos",
    "Images",
    "Illustrations",
    "Art",
    "Art Prints",
    "Artists",
    "Famous Artists",
    "Mediums",
    "Art Movements",
    "Themes",
    "Space",
    "Creative",
    "Funky",
    "Neon",
    "Glitter",
    "Calligraphy",
    "Handwriting",
    "Words",
    "Names",
    "Quotes",
    "Borders",
    "Frames",
    "Stickers",
    "Ripped Paper",
    "Photo Collage",
    "Simple Photo Collage",
    "Mood Boards",
    "Moodboards",
    "Brands",
    "Events & Holidays",
    "Inclusivity",
    "Brand Ideas",
    "Business & Marketing",
    "Social Media",
    "Presentation Slides",
    "Products",
    "Apparel",
    "Digital Devices",
    "Backdrops",
    "Studio Backdrops",
    "Creative Worlds",
    "rawpixel Library",
    "Art Publications",
    "Coloring",
    "Adult Coloring",
    "Kids Coloring",
    "Logo Maker",
    "Photo Effects",
    "Text Effects",
    "Overlay Effects",
    "Gradient Effects",
    "Birthday",
    "Anniversary",
    "Love",
    "LGBTQ",
    "Happy New Year",
    "Prints",
    "Remix",
    "Collage",
    "Alphabets",
    "Cute",
    "Retro",
    "Vintage",
    "3D",
    "Aesthetic",
    "Fantasy",
    "Futurism",
    "Washi Tape",
    "Plus Size Apparel",
    "Font Pairings",
    "Quotes & Inspiration",
    "undefined",
];

// Pattern-based skip (topics matching these patterns are format/style, not curated)
const SKIP_PATTERNS = [
    /Mockups?$/i,
    /Templates?$/i,
    /Backgrounds?$/i,
    /Wallpapers?$/i,
    /^(Abstract|Minimal|Creative|Cute|Feminine|Graphic|Textured|Floral|Nature|Galaxy|Gold|Wood|Paper|Marble|Concrete|Green|Peach|White|Black|Pink|Light|Blue|Memphis|Celebration|Business|Glitter|Blurred|Flat Lay|Fantasy|Room|Watercolor|3D) /i,
    /Patterns?$/i,
    /Textures?$/i,
    /Icons?$/i,
    /Elements?$/i,
    /Add-ons?$/i,
    /Fonts?$/i,
    /Presets?$/i,
    /Brushes?$/i,
    /Effects?$/i,
    /Logos?$/i,
    /Vector /i,
    /PSD /i,
    /PNG /i,
    / PSD$/i,
    / PNG$/i,
    /^Authentic /i,
    / Brand$/i,
    /Photoshop /i,
    /Illustrator /i,
    /Lightroom /i,
    /Instagram /i,
    /Facebook /i,
    /Twitter /i,
    /Pinterest /i,
    /Photo Shoots?$/i,
    /Alphabet$/i,
    /Alphabets$/i,
    / Frames$/i,
    / Borders$/i,
    /Posters$/i,
    /Moodboards$/i,
    /Scene Creator$/i,
    /Art Creator$/i,
    /Videos$/i,
    /GIFs$/i,
    /Footage$/i,
    /Coloring$/i,
];

function isUncategorizedTopic(title) {
    return UNCATEGORIZED_TOPICS.includes(title);
}

function shouldSkipTopic(title) {
    if (!title) return true;
    // Don't skip uncategorized source topics - they need to be synced
    if (isUncategorizedTopic(title)) return false;
    if (SKIP_TOPICS.includes(title)) return true;
    for (const pattern of SKIP_PATTERNS) {
        if (pattern.test(title)) return true;
    }
    return false;
}

async function syncTopicImages(topic) {
    if (!topic.tag) {
        return { total: 0, new: 0, updated: 0, skipped: true, reason: "no tag" };
    }

    if (shouldSkipTopic(topic.title)) {
        return { total: 0, new: 0, updated: 0, skipped: true, reason: "excluded" };
    }

    const images = await fetchImagesForTopic(topic.tag);

    let newCount = 0;
    let updatedCount = 0;

    const insertMany = db.transaction(() => {
        for (const image of images) {
            const result = upsertImage(image, "topic", topic.id);
            if (result.new) newCount++;
            if (result.updated) updatedCount++;
        }
    });
    insertMany();

    return { total: images.length, new: newCount, updated: updatedCount };
}

async function sync(options = {}) {
    const { onProgress = console.log, boardFilter = null, topicFilter = null, dryRun = false } = options;

    onProgress("=== RAWPIXEL CACHE SYNC ===\n");
    if (dryRun) {
        onProgress("*** DRY RUN MODE: Limited to 10 boards and 10 topics ***\n");
    }

    init();

    // ============ SYNC BOARDS ============
    onProgress("Fetching boards from API...");
    const apiBoards = await fetchAllBoards({ dryRun });
    onProgress(`  Found ${apiBoards.length} boards\n`);

    // Deduplicate boards by entity_id
    const seenBoardIds = new Set();
    const uniqueBoards = [];
    for (const board of apiBoards) {
        if (!seenBoardIds.has(board.entity_id)) {
            seenBoardIds.add(board.entity_id);
            uniqueBoards.push(board);
        }
    }
    if (uniqueBoards.length !== apiBoards.length) {
        onProgress(`  (Removed ${apiBoards.length - uniqueBoards.length} duplicate boards)\n`);
    }

    let boardsToSync = [];
    let boardsAtLimit = 0;
    const API_LIMIT = 100000;

    for (const board of uniqueBoards) {
        const cached = getCachedBoard(board.entity_id);
        const imageCount = cached ? getBoardImageCount(board.entity_id) : 0;

        // Skip if already at API limit (100k) - can't get more anyway
        if (imageCount >= API_LIMIT) {
            boardsAtLimit++;
            upsertBoard(board);
            continue;
        }

        if (dryRun || !cached || cached.changed !== board.changed || imageCount === 0) {
            boardsToSync.push(board);
        }

        upsertBoard(board);
    }

    if (boardsAtLimit > 0) {
        onProgress(`  (Skipping ${boardsAtLimit} boards at 100k API limit)\n`);
    }

    if (boardFilter) {
        boardsToSync = boardsToSync.filter(boardFilter);
    }

    onProgress(`Syncing images for ${boardsToSync.length} new/changed boards...`);

    let boardStats = { total: 0, new: 0, updated: 0 };

    for (let i = 0; i < boardsToSync.length; i++) {
        const board = boardsToSync[i];
        onProgress(`  [${i + 1}/${boardsToSync.length}] ${board.title}`);

        try {
            const result = await syncBoardImages(board);
            boardStats.total += result.total;
            boardStats.new += result.new;
            boardStats.updated += result.updated;
            onProgress(`    -> ${result.total} images (${result.new} new)`);
        } catch (err) {
            onProgress(`    -> Error: ${err.message}`);
        }
    }

    onProgress(`\nBoard sync complete: ${boardStats.total} images processed\n`);

    // ============ SYNC TOPICS ============
    onProgress("Fetching topics from API...");
    const apiTopics = await fetchAllTopics({ dryRun });
    onProgress(`  Found ${apiTopics.length} topics\n`);

    // Deduplicate topics by id
    const seenTopicIds = new Set();
    const uniqueTopics = [];
    for (const topic of apiTopics) {
        if (!seenTopicIds.has(topic.id)) {
            seenTopicIds.add(topic.id);
            uniqueTopics.push(topic);
        }
    }
    if (uniqueTopics.length !== apiTopics.length) {
        onProgress(`  (Removed ${apiTopics.length - uniqueTopics.length} duplicate topics)\n`);
    }

    let topicsToSync = [];
    let topicsAtLimit = 0;

    for (const topic of uniqueTopics) {
        const cached = getCachedTopic(topic.id);
        const imageCount = cached ? getTopicImageCount(topic.id) : 0;

        // Skip if already at API limit (100k) - can't get more anyway
        if (imageCount >= API_LIMIT) {
            topicsAtLimit++;
            upsertTopic(topic);
            continue;
        }

        const hasChanged = dryRun || !cached || cached.field_flag_count !== topic.field_flag_count || imageCount === 0;

        if (hasChanged) {
            topicsToSync.push(topic);
        }

        upsertTopic(topic);
    }

    if (topicsAtLimit > 0) {
        onProgress(`  (Skipping ${topicsAtLimit} topics at 100k API limit)\n`);
    }

    if (topicFilter) {
        topicsToSync = topicsToSync.filter(topicFilter);
    }

    onProgress(`Syncing images for ${topicsToSync.length} new/changed topics...`);

    let topicStats = { total: 0, new: 0, updated: 0 };

    for (let i = 0; i < topicsToSync.length; i++) {
        const topic = topicsToSync[i];
        onProgress(`  [${i + 1}/${topicsToSync.length}] ${topic.title}`);

        try {
            const result = await syncTopicImages(topic);
            if (result.skipped) {
                onProgress(`    -> Skipped (${result.reason})`);
            } else {
                topicStats.total += result.total;
                topicStats.new += result.new;
                topicStats.updated += result.updated;
                onProgress(`    -> ${result.total} images (${result.new} new)`);
            }
        } catch (err) {
            onProgress(`    -> Error: ${err.message}`);
        }
    }

    onProgress(`\nTopic sync complete: ${topicStats.total} images processed\n`);

    // Record last sync time
    setLastSyncTime();

    // ============ FINAL STATS ============
    const stats = getStats();
    onProgress("=== CACHE STATS ===");
    onProgress(`  Boards: ${stats.boardCount}`);
    onProgress(`  Topics: ${stats.topicCount}`);
    onProgress(`  Images: ${stats.imageCount}`);
    onProgress(`  CC0 Images: ${stats.cc0Count}`);
    onProgress(`  Images in multiple boards: ${stats.multiBoard}`);
    onProgress(`  Images in multiple topics: ${stats.multiTopic}`);
    onProgress(`  Images in both boards & topics: ${stats.inBoth}`);
    onProgress("");

    return stats;
}

// ============ FORCE RESYNC ============

async function resync(options = {}) {
    const { onProgress = console.log } = options;

    onProgress("=== RAWPIXEL FORCE RESYNC ===\n");
    onProgress("*** This will re-fetch ALL images for ALL boards and topics ***\n");

    init();

    // Clear all images and relationships
    onProgress("Clearing all cached images...");
    db.exec("DELETE FROM images");
    db.exec("DELETE FROM image_boards");
    db.exec("DELETE FROM image_topics");
    onProgress("  Done.\n");

    // Get all boards
    const allBoards = db.prepare("SELECT * FROM boards").all();
    onProgress(`Syncing images for ${allBoards.length} boards...`);

    let boardStats = { total: 0, new: 0 };

    for (let i = 0; i < allBoards.length; i++) {
        const board = allBoards[i];
        onProgress(`  [${i + 1}/${allBoards.length}] ${board.title}`);

        try {
            const result = await syncBoardImages({ entity_id: board.entity_id, title: board.title });
            boardStats.total += result.total;
            boardStats.new += result.new;
            onProgress(`    -> ${result.total} images (${result.new} new)`);
        } catch (err) {
            onProgress(`    -> Error: ${err.message}`);
        }
    }

    onProgress(`\nBoard resync complete: ${boardStats.total} images processed\n`);

    // Get all topics
    const allTopics = db.prepare("SELECT * FROM topics").all();
    onProgress(`Syncing images for ${allTopics.length} topics...`);

    let topicStats = { total: 0, new: 0 };

    for (let i = 0; i < allTopics.length; i++) {
        const row = allTopics[i];
        const topic = row.data ? JSON.parse(row.data) : row;
        onProgress(`  [${i + 1}/${allTopics.length}] ${topic.title}`);

        if (!topic.tag) {
            onProgress(`    -> Skipped (no tag)`);
            continue;
        }

        if (shouldSkipTopic(topic.title)) {
            onProgress(`    -> Skipped (excluded)`);
            continue;
        }

        try {
            const result = await syncTopicImages(topic);
            topicStats.total += result.total;
            topicStats.new += result.new;
            onProgress(`    -> ${result.total} images (${result.new} new)`);
        } catch (err) {
            onProgress(`    -> Error: ${err.message}`);
        }
    }

    onProgress(`\nTopic resync complete: ${topicStats.total} images processed\n`);

    // Record last sync time
    setLastSyncTime();

    const stats = getStats();
    onProgress("=== RESYNC COMPLETE ===");
    onProgress(`  Boards: ${stats.boardCount}`);
    onProgress(`  Topics: ${stats.topicCount}`);
    onProgress(`  Images: ${stats.imageCount}`);
    onProgress(`  CC0 Images: ${stats.cc0Count}`);
    onProgress("");

    return stats;
}

async function continueResync(options = {}) {
    const { onProgress = console.log } = options;

    onProgress("=== RAWPIXEL CONTINUE RESYNC ===\n");
    onProgress("*** Resuming sync - only processing collections without images ***\n");

    init();

    // Get boards without images
    const allBoards = db.prepare("SELECT * FROM boards").all();
    const boardsToSync = [];

    onProgress(`Checking ${allBoards.length} boards for missing images...`);
    for (let i = 0; i < allBoards.length; i++) {
        if (i % 500 === 0) {
            process.stdout.write(`  Checked ${i}/${allBoards.length}...\r`);
        }
        const board = allBoards[i];
        if (getBoardImageCount(board.entity_id) === 0) {
            boardsToSync.push(board);
        }
    }
    onProgress(`  Found ${boardsToSync.length} boards needing sync\n`);

    let boardStats = { total: 0, new: 0 };

    for (let i = 0; i < boardsToSync.length; i++) {
        const board = boardsToSync[i];
        onProgress(`  [${i + 1}/${boardsToSync.length}] ${board.title}`);

        try {
            const result = await syncBoardImages({ entity_id: board.entity_id, title: board.title });
            boardStats.total += result.total;
            boardStats.new += result.new;
            onProgress(`    -> ${result.total} images (${result.new} new)`);
        } catch (err) {
            onProgress(`    -> Error: ${err.message}`);
        }
    }

    onProgress(`\nBoard sync complete: ${boardStats.total} images processed\n`);

    // Get topics without images (excluding skipped topics)
    const allTopics = db.prepare("SELECT * FROM topics WHERE tag IS NOT NULL").all();
    const topicsToSync = [];

    onProgress(`Checking ${allTopics.length} topics for missing images...`);
    for (let i = 0; i < allTopics.length; i++) {
        if (i % 500 === 0) {
            process.stdout.write(`  Checked ${i}/${allTopics.length}...\r`);
        }
        const topic = allTopics[i];
        // Skip excluded topics
        if (shouldSkipTopic(topic.title)) {
            continue;
        }
        if (getTopicImageCount(topic.id) === 0) {
            topicsToSync.push(topic);
        }
    }
    onProgress(`  Found ${topicsToSync.length} topics needing sync\n`);

    let topicStats = { total: 0, new: 0 };

    for (let i = 0; i < topicsToSync.length; i++) {
        const row = topicsToSync[i];
        const topic = row.data ? JSON.parse(row.data) : row;
        onProgress(`  [${i + 1}/${topicsToSync.length}] ${topic.title}`);

        try {
            const result = await syncTopicImages(topic);
            topicStats.total += result.total;
            topicStats.new += result.new;
            onProgress(`    -> ${result.total} images (${result.new} new)`);
        } catch (err) {
            onProgress(`    -> Error: ${err.message}`);
        }
    }

    onProgress(`\nTopic sync complete: ${topicStats.total} images processed\n`);

    // Record last sync time
    setLastSyncTime();

    const stats = getStats();
    onProgress("=== CONTINUE RESYNC COMPLETE ===");
    onProgress(`  Boards: ${stats.boardCount}`);
    onProgress(`  Topics: ${stats.topicCount}`);
    onProgress(`  Images: ${stats.imageCount}`);
    onProgress(`  CC0 Images: ${stats.cc0Count}`);
    onProgress("");

    return stats;
}

// ============ QUERY HELPERS ============

function getStats() {
    const boardCount = db.prepare("SELECT COUNT(*) as count FROM boards").get().count;
    const topicCount = db.prepare("SELECT COUNT(*) as count FROM topics").get().count;
    const imageCount = db.prepare("SELECT COUNT(*) as count FROM images").get().count;
    const cc0Count = db.prepare("SELECT COUNT(*) as count FROM images WHERE is_cc0 = 1").get().count;

    const multiBoard = db.prepare(`
        SELECT COUNT(*) as count FROM (
            SELECT image_id FROM image_boards GROUP BY image_id HAVING COUNT(*) > 1
        )
    `).get().count;

    const multiTopic = db.prepare(`
        SELECT COUNT(*) as count FROM (
            SELECT image_id FROM image_topics GROUP BY image_id HAVING COUNT(*) > 1
        )
    `).get().count;

    const inBoth = db.prepare(`
        SELECT COUNT(DISTINCT ib.image_id) as count
        FROM image_boards ib
        INNER JOIN image_topics it ON ib.image_id = it.image_id
    `).get().count;

    return { boardCount, topicCount, imageCount, cc0Count, multiBoard, multiTopic, inBoth };
}

function getAllBoards() {
    return db.prepare("SELECT * FROM boards").all().map(row => row.data ? JSON.parse(row.data) : row);
}

function getAllTopics() {
    return db.prepare("SELECT * FROM topics").all().map(row => row.data ? JSON.parse(row.data) : row);
}

function getAllImages() {
    return db.prepare("SELECT * FROM images").all().map(row => row.data ? JSON.parse(row.data) : row);
}

function getCC0Images() {
    return db.prepare("SELECT * FROM images WHERE is_cc0 = 1").all().map(row => row.data ? JSON.parse(row.data) : row);
}

function getImage(id) {
    const row = db.prepare("SELECT * FROM images WHERE id = ?").get(id);
    return row && row.data ? JSON.parse(row.data) : row;
}

function getImagesForBoard(boardId) {
    return db.prepare(`
        SELECT i.* FROM images i
        INNER JOIN image_boards ib ON i.id = ib.image_id
        WHERE ib.board_id = ?
    `).all(boardId).map(row => row.data ? JSON.parse(row.data) : row);
}

function getImagesForTopic(topicId) {
    return db.prepare(`
        SELECT i.* FROM images i
        INNER JOIN image_topics it ON i.id = it.image_id
        WHERE it.topic_id = ?
    `).all(topicId).map(row => row.data ? JSON.parse(row.data) : row);
}

function getBoardsWithCC0Images() {
    return db.prepare(`
        SELECT DISTINCT b.* FROM boards b
        INNER JOIN image_boards ib ON b.entity_id = ib.board_id
        INNER JOIN images i ON ib.image_id = i.id
        WHERE i.is_cc0 = 1
    `).all().map(row => row.data ? JSON.parse(row.data) : row);
}

function getTopicsWithCC0Images() {
    return db.prepare(`
        SELECT DISTINCT t.* FROM topics t
        INNER JOIN image_topics it ON t.id = it.topic_id
        INNER JOIN images i ON it.image_id = i.id
        WHERE i.is_cc0 = 1
    `).all().map(row => row.data ? JSON.parse(row.data) : row);
}

// Get IDs of uncategorized source topics
function getUncategorizedTopicIds() {
    const placeholders = UNCATEGORIZED_TOPICS.map(() => "?").join(",");
    return db.prepare(`SELECT id FROM topics WHERE title IN (${placeholders})`)
        .all(...UNCATEGORIZED_TOPICS)
        .map(row => row.id);
}

// Get curated topic IDs (non-uncategorized, non-skipped topics)
function getCuratedTopicIds() {
    const allTopics = db.prepare("SELECT id, title FROM topics").all();
    return allTopics
        .filter(t => !isUncategorizedTopic(t.title) && !shouldSkipTopic(t.title))
        .map(t => t.id);
}

// Get uncategorized CC0 images - images that are CC0 but only appear in
// uncategorized topics (Public Domain, CC0, Creative Commons) and no curated topics or boards
function getUncategorizedCC0Images() {
    const uncategorizedTopicIds = getUncategorizedTopicIds();
    const curatedTopicIds = getCuratedTopicIds();

    if (uncategorizedTopicIds.length === 0) {
        return [];
    }

    // Find CC0 images that:
    // 1. Appear in at least one uncategorized topic
    // 2. Do NOT appear in any board
    // 3. Do NOT appear in any curated topic
    const uncatPlaceholders = uncategorizedTopicIds.map(() => "?").join(",");
    const curatedPlaceholders = curatedTopicIds.length > 0
        ? curatedTopicIds.map(() => "?").join(",")
        : "NULL";

    const query = `
        SELECT DISTINCT i.* FROM images i
        INNER JOIN image_topics it ON i.id = it.image_id
        WHERE i.is_cc0 = 1
          AND it.topic_id IN (${uncatPlaceholders})
          AND i.id NOT IN (SELECT image_id FROM image_boards)
          ${curatedTopicIds.length > 0 ? `AND i.id NOT IN (
              SELECT image_id FROM image_topics WHERE topic_id IN (${curatedPlaceholders})
          )` : ""}
    `;

    const params = [...uncategorizedTopicIds];
    if (curatedTopicIds.length > 0) {
        params.push(...curatedTopicIds);
    }

    return db.prepare(query).all(...params).map(row => row.data ? JSON.parse(row.data) : row);
}

// ============ CLI ============

if (require.main === module) {
    const arg = process.argv[2];

    if (arg === "resync") {
        console.log("Running full resync (clears all images first)...\n");
        resync().then(() => process.exit(0)).catch((err) => {
            console.error("Resync failed:", err);
            process.exit(1);
        });
    } else {
        console.log("Running continue resync (resumes where left off)...\n");
        continueResync().then(() => process.exit(0)).catch((err) => {
            console.error("Continue resync failed:", err);
            process.exit(1);
        });
    }
}

// ============ EXPORTS ============

module.exports = {
    init,
    sync,
    resync,
    continueResync,
    fetchAllBoards,
    fetchAllTopics,
    fetchImagesForBoard,
    fetchImagesForTopic,
    getStats,
    getAllBoards,
    getAllTopics,
    getAllImages,
    getCC0Images,
    getImage,
    getImagesForBoard,
    getImagesForTopic,
    getBoardsWithCC0Images,
    getTopicsWithCC0Images,
    getUncategorizedCC0Images,
    getLastSyncTime,
    getLastSyncAgo,
    UNCATEGORIZED_TOPICS,
};
