const fs = require("fs");
const path = require("path");
const inquirer = require("inquirer");
const cache = require("./cache");

let SESSION_COOKIE = ""; // Get from rawpixel.com cookies (SSESS77... format)
let DOWNLOAD_PATH = String.raw`J:\My Drive\Work\Software\Fruitful\Fruitful Library\Fruitful Stock\Stock\Images\CC0`;
let PATH_SEPARATOR = path.sep; // Default to system separator
let USE_DESCRIPTIVE_NAMES = false;
const DRY_RUN = process.argv.includes("--dry-run");

const sanitizeFilename = (name) => {
    return name.replace(/[<>:"/\\|?*]/g, "_").trim();
};

const ensureDirectoryExistence = (filePath) => {
    const dirname = path.dirname(filePath);
    if (fs.existsSync(dirname)) {
        return true;
    }
    ensureDirectoryExistence(dirname);
    fs.mkdirSync(dirname);
};

const fileExists = (filePath) => {
    return fs.existsSync(filePath);
};

const findExistingFile = (directory, imageId) => {
    // Check if directory exists
    if (!fs.existsSync(directory)) {
        return null;
    }

    const files = fs.readdirSync(directory);

    // Look for browser-downloaded files with pattern: image-from-rawpixel-id-{id}-original.jpg
    // or any file containing id-{imageId}
    const idPattern = new RegExp(`id-${imageId}`, "i");

    for (const file of files) {
        if (idPattern.test(file)) {
            return file;
        }
    }

    return null;
};

const getToken = async () => {
    const response = await fetch("https://www.rawpixel.com/api/v1/user/session", {
        headers: {
            cookie: SESSION_COOKIE,
        },
        method: "POST",
    }).then((res) => res.json());

    if (!response.token) {
        throw new Error("Failed to get token. Check your session cookie.");
    }

    return response.token;
};

const getBoardsWithCC0 = async () => {
    const boards = await cache.getBoardsWithCC0Images();
    return boards.map((board) => ({
        id: board.entity_id,
        title: board.title,
        type: "board",
    })).sort((a, b) => a.title.localeCompare(b.title));
};

const getTopicsWithCC0 = async () => {
    const topics = await cache.getTopicsWithCC0Images();
    return topics.map((topic) => ({
        id: topic.id,
        title: topic.title,
        tag: topic.tag,
        type: "topic",
    })).sort((a, b) => a.title.localeCompare(b.title));
};

const getImagesFromCache = async (source) => {
    let images;

    if (source.type === "board") {
        images = await cache.getImagesForBoard(source.id);
    } else if (source.type === "topic") {
        images = await cache.getImagesForTopic(source.id);
    } else if (source.type === "uncategorized") {
        images = await cache.getUncategorizedCC0Images();
        // Uncategorized images are already filtered to CC0
        return images.map((image) => {
            const slug = image.alias ? image.alias.split("/").pop() : null;
            return {
                id: image.id,
                title: image.metadata?.title || image.title || `Image ${image.id}`,
                slug: slug,
            };
        });
    }

    // Filter to only CC0 images and map to the format we need
    return images
        .filter((img) => img.isCC0)
        .map((image) => {
            const slug = image.alias ? image.alias.split("/").pop() : null;
            return {
                id: image.id,
                title: image.metadata?.title || image.title || `Image ${image.id}`,
                slug: slug,
            };
        });
};

const joinPath = (...parts) => {
    return parts.join(PATH_SEPARATOR);
};

const checkImage = (image, collectionTitle) => {
    const sanitizedBoardTitle = sanitizeFilename(collectionTitle);
    const boardDir = joinPath(DOWNLOAD_PATH, sanitizedBoardTitle);

    const baseName = USE_DESCRIPTIVE_NAMES && image.slug
        ? `id-${image.id}-${sanitizeFilename(image.slug)}`
        : `id-${image.id}`;
    const fileName = joinPath(boardDir, `${baseName}.jpeg`);

    const existingFile = findExistingFile(boardDir, image.id);
    if (existingFile) {
        return {
            wouldSkip: true,
            targetPath: fileName,
            matchedFile: joinPath(boardDir, existingFile),
            collectionTitle: sanitizedBoardTitle,
        };
    }

    return {
        wouldSkip: false,
        targetPath: fileName,
        collectionTitle: sanitizedBoardTitle,
    };
};

const downloadImage = async (image, collectionTitle, index, total) => {
    const sanitizedBoardTitle = sanitizeFilename(collectionTitle);
    const boardDir = joinPath(DOWNLOAD_PATH, sanitizedBoardTitle);

    // Always include id- prefix for consistent matching
    // Descriptive: id-8920650-free-photo-image-nurse.jpeg
    // ID only: id-8920650.jpeg
    const baseName = USE_DESCRIPTIVE_NAMES && image.slug
        ? `id-${image.id}-${sanitizeFilename(image.slug)}`
        : `id-${image.id}`;
    const fileName = joinPath(boardDir, `${baseName}.jpeg`);

    // Check for any existing file with this image ID (matches browser downloads and our naming)
    const existingFile = findExistingFile(boardDir, image.id);
    if (existingFile) {
        console.log(`[${index}/${total}] Skipping (exists): ${existingFile}`);
        return { skipped: true };
    }

    console.log(`[${index}/${total}] Downloading: ${image.title}`);

    try {
        const token = await getToken();

        const response = await fetch(
            `https://www.rawpixel.com/api/v1/image/download/${image.id}/jpeg`,
            {
                headers: {
                    "x-csrf-token": token,
                    cookie: SESSION_COOKIE,
                },
                method: "POST",
            }
        ).then((res) => res.json());

        if (!response.downloadUrl) {
            console.log(`  Error: No download URL for ${image.title}`);
            return { error: true };
        }

        ensureDirectoryExistence(fileName);

        const fileStream = fs.createWriteStream(fileName);
        const stream = new WritableStream({
            write(chunk) {
                fileStream.write(chunk);
            },
        });

        const res = await fetch(response.downloadUrl);
        await res.body.pipeTo(stream);

        return { success: true };
    } catch (err) {
        console.log(`  Error downloading ${image.title}: ${err.message}`);
        return { error: true };
    }
};

const writeDryRunReport = (toDownload, toSkip) => {
    const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
    const reportPath = joinPath(DOWNLOAD_PATH, `dry-run-report-${timestamp}.txt`);

    let report = "";
    report += "═══════════════════════════════════════════════════════════════\n";
    report += "                    DRY RUN REPORT\n";
    report += `                    ${new Date().toLocaleString()}\n`;
    report += "═══════════════════════════════════════════════════════════════\n\n";

    report += `SUMMARY\n`;
    report += `-------\n`;
    report += `Would download: ${toDownload.length}\n`;
    report += `Would skip:     ${toSkip.length}\n`;
    report += `Total:          ${toDownload.length + toSkip.length}\n\n`;

    // Group by board
    const downloadByBoard = {};
    const skipByBoard = {};

    for (const item of toDownload) {
        if (!downloadByBoard[item.collectionTitle]) downloadByBoard[item.collectionTitle] = [];
        downloadByBoard[item.collectionTitle].push(item);
    }

    for (const item of toSkip) {
        if (!skipByBoard[item.collectionTitle]) skipByBoard[item.collectionTitle] = [];
        skipByBoard[item.collectionTitle].push(item);
    }

    report += "═══════════════════════════════════════════════════════════════\n";
    report += "                    WOULD DOWNLOAD\n";
    report += "═══════════════════════════════════════════════════════════════\n\n";

    for (const board of Object.keys(downloadByBoard).sort()) {
        report += `📁 ${board}\n`;
        report += `${"─".repeat(60)}\n`;
        for (const item of downloadByBoard[board]) {
            report += `  → ${item.targetPath}\n`;
        }
        report += "\n";
    }

    if (toDownload.length === 0) {
        report += "(none)\n\n";
    }

    report += "═══════════════════════════════════════════════════════════════\n";
    report += "                    WOULD SKIP (EXISTS)\n";
    report += "═══════════════════════════════════════════════════════════════\n\n";

    for (const board of Object.keys(skipByBoard).sort()) {
        report += `📁 ${board}\n`;
        report += `${"─".repeat(60)}\n`;
        for (const item of skipByBoard[board]) {
            report += `  ✓ ${item.targetPath}\n`;
            report += `    matched: ${item.matchedFile}\n`;
        }
        report += "\n";
    }

    if (toSkip.length === 0) {
        report += "(none)\n\n";
    }

    // Ensure download path exists for report
    if (!fs.existsSync(DOWNLOAD_PATH)) {
        fs.mkdirSync(DOWNLOAD_PATH, { recursive: true });
    }

    fs.writeFileSync(reportPath, report);
    return reportPath;
};

const validateCookie = async () => {
    try {
        await getToken();
        return true;
    } catch (err) {
        return false;
    }
};

const promptSessionCookie = async () => {
    // If cookie is already set, validate it first
    if (SESSION_COOKIE) {
        console.log("Validating existing session cookie...");
        if (await validateCookie()) {
            console.log("Session cookie is valid!\n");
            return true;
        }
        console.log("Existing session cookie is invalid.\n");
    }

    // Prompt for cookie
    const { cookie } = await inquirer.prompt([
        {
            type: "input",
            name: "cookie",
            message: "Enter your session cookie (SSESS77... format):",
            validate: (input) => {
                if (!input.trim()) return "Session cookie is required";
                return true;
            },
        },
    ]);

    SESSION_COOKIE = cookie.trim();

    console.log("Validating session cookie...");
    if (await validateCookie()) {
        console.log("Session cookie is valid!\n");
        return true;
    }

    console.log("Invalid session cookie. Please try again.\n");
    return false;
};

const detectPathSeparator = (inputPath) => {
    const backslashCount = (inputPath.match(/\\/g) || []).length;
    const forwardSlashCount = (inputPath.match(/\//g) || []).length;

    if (backslashCount > forwardSlashCount) return "\\";
    if (forwardSlashCount > backslashCount) return "/";
    return path.sep; // Default to system separator
};

const promptDownloadPath = async () => {
    const { usePath } = await inquirer.prompt([
        {
            type: "confirm",
            name: "usePath",
            message: `Use default download path (${DOWNLOAD_PATH})?`,
            default: true,
        },
    ]);

    if (!usePath) {
        const { customPath } = await inquirer.prompt([
            {
                type: "input",
                name: "customPath",
                message: "Enter download path:",
                validate: (input) => {
                    if (!input.trim()) return "Path is required";
                    return true;
                },
            },
        ]);
        DOWNLOAD_PATH = customPath.trim();
        PATH_SEPARATOR = detectPathSeparator(DOWNLOAD_PATH);
    } else {
        PATH_SEPARATOR = detectPathSeparator(DOWNLOAD_PATH);
    }

    if (!fs.existsSync(DOWNLOAD_PATH)) {
        const { createDir } = await inquirer.prompt([
            {
                type: "confirm",
                name: "createDir",
                message: `Directory "${DOWNLOAD_PATH}" doesn't exist. Create it?`,
                default: true,
            },
        ]);

        if (createDir) {
            fs.mkdirSync(DOWNLOAD_PATH, { recursive: true });
            console.log(`Created directory: ${DOWNLOAD_PATH}\n`);
        } else {
            console.log("Cannot proceed without a valid download path.");
            process.exit(1);
        }
    }
};

const promptNamingPreference = async () => {
    const { useDescriptive } = await inquirer.prompt([
        {
            type: "confirm",
            name: "useDescriptive",
            message: "Use descriptive filenames? (No = use image ID only)",
            default: false,
        },
    ]);

    USE_DESCRIPTIVE_NAMES = useDescriptive;
};

const promptSearch = async (itemType) => {
    const { searchTerm } = await inquirer.prompt([
        {
            type: "input",
            name: "searchTerm",
            message: `Search ${itemType} (leave empty to show all):`,
        },
    ]);
    return searchTerm.trim().toLowerCase();
};

const filterItems = (items, searchTerm, key = "title") => {
    if (!searchTerm) return items;
    const searchLower = searchTerm.toLowerCase();
    return items.filter((item) => {
        // Match on title/name
        const titleMatch = item[key] && item[key].toLowerCase().includes(searchLower);
        // Match on ID (convert to string for partial matching)
        const idMatch = item.id && String(item.id).includes(searchTerm);
        return titleMatch || idMatch;
    });
};

const searchCachedImages = async (searchTerm, maxResults = 100) => {
    console.log(`\nSearching cached CC0 images for "${searchTerm}"...`);

    const allImages = await cache.getCC0Images();
    const searchLower = searchTerm.toLowerCase();

    const matches = allImages.filter((img) => {
        const title = (img.metadata?.title || img.title || "").toLowerCase();
        const keywords = (img.metadata?.keywords || []).join(" ").toLowerCase();
        // Also search by ID (partial match)
        const idMatch = String(img.id).includes(searchTerm);
        return title.includes(searchLower) || keywords.includes(searchLower) || idMatch;
    });

    console.log(`Found ${matches.length} matching CC0 images (showing first ${Math.min(matches.length, maxResults)})\n`);

    return matches.slice(0, maxResults).map((image) => {
        const slug = image.alias ? image.alias.split("/").pop() : null;
        return {
            id: image.id,
            title: image.metadata?.title || image.title || `Image ${image.id}`,
            slug: slug,
        };
    });
};

const promptCachedSearch = async () => {
    const { searchTerm } = await inquirer.prompt([
        {
            type: "input",
            name: "searchTerm",
            message: "Enter search term:",
            validate: (input) => {
                if (!input.trim()) return "Search term is required";
                return true;
            },
        },
    ]);

    const { maxResults } = await inquirer.prompt([
        {
            type: "number",
            name: "maxResults",
            message: "Max results to show:",
            default: 100,
        },
    ]);

    const images = await searchCachedImages(searchTerm.trim(), maxResults);
    return { images, searchTerm: searchTerm.trim() };
};

const promptCollectionSelection = async (collections, hasUncategorized = false, uncategorizedCount = 0) => {
    let filteredCollections = collections;
    let searchTerm = "";

    // Count boards and topics
    const boardCount = collections.filter((s) => s.type === "board").length;
    const topicCount = collections.filter((s) => s.type === "topic").length;

    while (true) {
        const choices = [
            { name: ">>> Select ALL collections <<<", value: "all" },
            { name: ">>> Search collections <<<", value: "search" },
            ...(searchTerm ? [{ name: ">>> Clear filter / Show all <<<", value: "clear" }] : []),
            { name: ">>> Search all CC0 images <<<", value: "search_images" },
            ...(hasUncategorized ? [{
                name: `[U] Uncategorized (${uncategorizedCount} images not in curated collections)`,
                value: { id: "uncategorized", title: "Uncategorized", type: "uncategorized" },
            }] : []),
            new inquirer.Separator(`─── ${filteredCollections.length} Collections (${boardCount} boards, ${topicCount} topics) ${searchTerm ? `(filtered: "${searchTerm}")` : ""} ───`),
            ...filteredCollections.map((collection) => ({
                name: `[${collection.type === "board" ? "B" : "T"}] ${collection.title}`,
                value: collection,
            })),
        ];

        const { selectedCollections } = await inquirer.prompt([
            {
                type: "checkbox",
                name: "selectedCollections",
                message: "Select collections to download from:",
                choices,
                pageSize: choices.length,
                validate: (answer) => {
                    if (answer.length === 0) return "Please select at least one option";
                    return true;
                },
            },
        ]);

        // If select all was chosen
        if (selectedCollections.includes("all")) {
            return { collections: filteredCollections, isAll: true };
        }

        // If search collections was selected, prompt for search term and loop
        if (selectedCollections.includes("search")) {
            searchTerm = await promptSearch("collections");
            filteredCollections = filterItems(collections, searchTerm);
            console.log(`Found ${filteredCollections.length} collections matching "${searchTerm}"\n`);
            continue;
        }

        // If clear filter was selected, reset and loop
        if (selectedCollections.includes("clear")) {
            searchTerm = "";
            filteredCollections = collections;
            console.log(`Showing all ${collections.length} collections\n`);
            continue;
        }

        // If image search was selected
        if (selectedCollections.includes("search_images")) {
            return { searchImages: true };
        }

        if (selectedCollections.length === 0) {
            console.log("Please select at least one collection.\n");
            continue;
        }

        return { collections: selectedCollections, isAll: false };
    }
};

const promptImageSelection = async (images, collectionTitle) => {
    console.log(`\nFetched ${images.length} images from "${collectionTitle}"`);

    let filteredImages = images;
    let searchTerm = "";

    while (true) {
        const choices = [
            { name: ">>> Download ALL images from this collection <<<", value: "all" },
            { name: "[Search / Filter images]", value: "search" },
            ...(searchTerm ? [{ name: "[Clear filter / Show all]", value: "clear" }] : []),
            new inquirer.Separator(`─── ${filteredImages.length} Images ${searchTerm ? `(filtered: "${searchTerm}")` : ""} ───`),
            ...filteredImages.map((image) => ({
                name: image.title,
                value: image,
            })),
        ];

        const { selectedImages } = await inquirer.prompt([
            {
                type: "checkbox",
                name: "selectedImages",
                message: "Select images to download:",
                choices,
                pageSize: choices.length,
                validate: (answer) => {
                    if (answer.length === 0) return "Please select at least one option";
                    return true;
                },
            },
        ]);

        // If search was selected, prompt for search term and loop
        if (selectedImages.includes("search")) {
            searchTerm = await promptSearch("images");
            filteredImages = filterItems(images, searchTerm);
            console.log(`Found ${filteredImages.length} images matching "${searchTerm}"\n`);
            continue;
        }

        // If clear filter was selected, reset and loop
        if (selectedImages.includes("clear")) {
            searchTerm = "";
            filteredImages = images;
            console.log(`Showing all ${images.length} images\n`);
            continue;
        }

        if (selectedImages.includes("all")) {
            return filteredImages;
        }

        if (selectedImages.length === 0) {
            console.log("Please select at least one image.\n");
            continue;
        }

        return selectedImages;
    }
};

const promptImageLimit = async () => {
    const { hasLimit } = await inquirer.prompt([
        {
            type: "confirm",
            name: "hasLimit",
            message: "Set a limit on images per collection?",
            default: false,
        },
    ]);

    if (!hasLimit) {
        return null;
    }

    const { limit } = await inquirer.prompt([
        {
            type: "number",
            name: "limit",
            message: "Max images per collection:",
            default: 10,
            validate: (input) => {
                if (isNaN(input) || input < 1) return "Please enter a valid number";
                return true;
            },
        },
    ]);

    return limit;
};

const main = async () => {
    console.log("╔═══════════════════════════════════════════╗");
    console.log("║     RAWPIXEL INTERACTIVE DOWNLOADER       ║");
    if (DRY_RUN) {
        console.log("║              *** DRY RUN ***              ║");
    }
    console.log("╚═══════════════════════════════════════════╝\n");

    // Initialize cache (loads DB but doesn't sync)
    cache.init();

    // Step 1: Show last sync time and optionally sync
    const lastSyncAgo = cache.getLastSyncAgo();
    if (lastSyncAgo) {
        console.log(`Last synced: ${lastSyncAgo}\n`);
    } else {
        console.log("Cache has never been synced.\n");
    }

    const { shouldSync } = await inquirer.prompt([
        {
            type: "confirm",
            name: "shouldSync",
            message: lastSyncAgo
                ? "Would you like to sync the cache with rawpixel API?"
                : "Would you like to sync the cache now? (Required for first use)",
            default: !lastSyncAgo, // Default yes if never synced
        },
    ]);

    if (shouldSync) {
        if (DRY_RUN) {
            console.log("\nSyncing cache (DRY RUN - limited to 10 boards/topics)...\n");
        } else {
            console.log("\nSyncing cache with rawpixel API...\n");
        }
        await cache.sync({ onProgress: console.log, dryRun: DRY_RUN });
    } else {
        const stats = cache.getStats();
        if (stats.imageCount === 0) {
            console.log("\nNo cached data available. Please sync first.\n");
            const { forceSyncAnyway } = await inquirer.prompt([
                {
                    type: "confirm",
                    name: "forceSyncAnyway",
                    message: "Sync now?",
                    default: true,
                },
            ]);
            if (forceSyncAnyway) {
                await cache.sync({ onProgress: console.log, dryRun: DRY_RUN });
            } else {
                console.log("Cannot proceed without cached data. Exiting.");
                return;
            }
        } else {
            console.log(`Using cached data (${stats.imageCount} images, ${stats.cc0Count} CC0)\n`);
        }
    }

    // Step 2: Get session cookie
    let cookieValid = false;
    while (!cookieValid) {
        cookieValid = await promptSessionCookie();
    }

    // Step 3: Get download path
    await promptDownloadPath();

    // Step 4: Naming preference
    await promptNamingPreference();

    // Step 5: Get collections with CC0 images from cache
    console.log("\nLoading collections with CC0 images from cache...");
    const [boards, topics] = await Promise.all([
        getBoardsWithCC0(),
        getTopicsWithCC0(),
    ]);

    // Combine boards and topics, filtering out uncategorized source topics from direct selection
    const uncategorizedTopicTitles = cache.UNCATEGORIZED_TOPICS || [];
    const allCollections = [...boards, ...topics]
        .filter(c => !uncategorizedTopicTitles.includes(c.title))
        .sort((a, b) => a.title.localeCompare(b.title));

    // Count uncategorized images
    const uncategorizedImages = await cache.getUncategorizedCC0Images();
    const hasUncategorized = uncategorizedImages.length > 0;

    console.log(`Found ${boards.length} boards and ${topics.length} topics with CC0 images`);
    if (hasUncategorized) {
        console.log(`Found ${uncategorizedImages.length} uncategorized CC0 images (not in curated collections)`);
    }
    console.log("");

    const result = await promptCollectionSelection(allCollections, hasUncategorized, uncategorizedImages.length);

    let downloadQueue = [];

    // Handle image search mode
    if (result.searchImages) {
        const { images, searchTerm } = await promptCachedSearch();
        if (images.length === 0) {
            console.log("No images found. Exiting.");
            return;
        }

        const selectedImages = await promptImageSelection(images, `Search: ${searchTerm}`);
        downloadQueue = selectedImages.map((img) => ({
            image: img,
            collectionTitle: `Search-${searchTerm}`,
        }));
    } else {
        const { collections: selectedCollections, isAll } = result;
        const isSingleCollection = selectedCollections.length === 1 && !isAll;

        if (isSingleCollection) {
            // Single collection mode: let user pick specific images
            const collection = selectedCollections[0];
            console.log(`\nLoading CC0 images from "${collection.title}"...`);
            const images = await getImagesFromCache(collection);
            console.log(`Found ${images.length} CC0 images`);

            const selectedImages = await promptImageSelection(images, collection.title);

            downloadQueue = selectedImages.map((img) => ({
                image: img,
                collectionTitle: collection.title,
            }));
        } else {
            // Multi-collection mode: ask for image limit
            const limit = await promptImageLimit();

            console.log("\nBuilding download queue from cache...");
            for (const collection of selectedCollections) {
                process.stdout.write(`  Loading "${collection.title}"...`);
                const images = await getImagesFromCache(collection);
                const imagesToDownload = limit ? images.slice(0, limit) : images;

                for (const img of imagesToDownload) {
                    downloadQueue.push({
                        image: img,
                        collectionTitle: collection.title,
                    });
                }
                console.log(` ${imagesToDownload.length} CC0 images`);
            }
        }
    }

    // Step 5: Confirm and download (or dry run)
    console.log(`\n═══════════════════════════════════════════`);
    console.log(`Total images to process: ${downloadQueue.length}`);
    console.log(`Download location: ${DOWNLOAD_PATH}`);
    console.log(`Filename style: ${USE_DESCRIPTIVE_NAMES ? "Descriptive" : "ID only"}`);
    if (DRY_RUN) {
        console.log(`Mode: DRY RUN (no files will be downloaded)`);
    }
    console.log(`═══════════════════════════════════════════\n`);

    const { confirmDownload } = await inquirer.prompt([
        {
            type: "confirm",
            name: "confirmDownload",
            message: DRY_RUN ? "Generate dry run report?" : "Start downloading?",
            default: true,
        },
    ]);

    if (!confirmDownload) {
        console.log(DRY_RUN ? "Dry run cancelled." : "Download cancelled.");
        return;
    }

    if (DRY_RUN) {
        // Dry run mode: check all files and generate report
        const toDownload = [];
        const toSkip = [];

        console.log("\nAnalyzing files...\n");

        for (let i = 0; i < downloadQueue.length; i++) {
            const { image, collectionTitle } = downloadQueue[i];
            const result = checkImage(image, collectionTitle);

            if (result.wouldSkip) {
                toSkip.push(result);
                console.log(`[${i + 1}/${downloadQueue.length}] Would skip: ${image.title}`);
            } else {
                toDownload.push(result);
                console.log(`[${i + 1}/${downloadQueue.length}] Would download: ${image.title}`);
            }
        }

        const reportPath = writeDryRunReport(toDownload, toSkip);

        console.log("\n═══════════════════════════════════════════");
        console.log("              DRY RUN COMPLETE             ");
        console.log("═══════════════════════════════════════════");
        console.log(`  Would download: ${toDownload.length}`);
        console.log(`  Would skip:     ${toSkip.length}`);
        console.log(`\n  Report saved to:\n  ${reportPath}`);
        console.log(`═══════════════════════════════════════════\n`);
    } else {
        // Normal mode: download files
        let downloaded = 0;
        let skipped = 0;
        let errors = 0;

        console.log("\nStarting downloads...\n");

        for (let i = 0; i < downloadQueue.length; i++) {
            const { image, collectionTitle } = downloadQueue[i];
            const result = await downloadImage(image, collectionTitle, i + 1, downloadQueue.length);

            if (result.skipped) skipped++;
            else if (result.error) errors++;
            else downloaded++;
        }

        // Summary
        console.log("\n═══════════════════════════════════════════");
        console.log("                 COMPLETE                  ");
        console.log("═══════════════════════════════════════════");
        console.log(`  Downloaded: ${downloaded}`);
        console.log(`  Skipped:    ${skipped}`);
        console.log(`  Errors:     ${errors}`);
        console.log(`═══════════════════════════════════════════\n`);
    }
};

main().catch(console.error);
