const puppeteer = require('puppeteer');
const path = require('path');
const sharp = require('sharp');
const fs = require('fs');

// Chrome's sandbox cannot start when Ubuntu restricts unprivileged user namespaces
// (kernel.apparmor_restrict_unprivileged_userns=1, "No usable sandbox"). Disabling it is acceptable here because
// Chrome only renders our own local certificate HTML and images.
const LAUNCH_OPTIONS = { headless: true, args: ['--no-sandbox', '--disable-setuid-sandbox'] };

function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

async function exampleFunction() {
    console.log("Before sleep");
    await sleep(2000);  // Pauses for 2000 milliseconds (2 seconds)
    console.log("After sleep");
}


async function convertHtmlToPng(htmlFilePath, pdfFilePath) {
    const browser = await puppeteer.launch(LAUNCH_OPTIONS);
    // Close the browser even if rendering fails, so failed certificates do not leave Chrome processes behind
    try {
        const page = await browser.newPage();

        await page.setViewport({ width: 3840, height: 2160 });  // Sets the size of the screen of the virtual browser

        // Load the HTML file into Puppeteer
        const fileUrl = 'file://' + path.resolve(htmlFilePath);
        await page.goto(fileUrl, { waitUntil: 'networkidle0' });

        // wait for the selector appear on the page
        await page.screenshot({
            "type": "png", // can also be "jpeg" or "webp" (recommended)
            "path": pdfFilePath,  // where to save it
            "fullPage": true,  // will scroll down to capture everything if true
        });
    } finally {
        await browser.close();
    }
    console.log('png generated: ' + pdfFilePath);
}

function cropImage(inputPath, outputPath) {
    // Define the crop area
    const cropOptions = {
        left: 0,   // X offset
        top: 0,    // Y offset
        width: 1400,  // Width of the crop area
        height: 835  // Height of the crop area
    };

    // Return the promise so the caller waits for the cropped file before converting it, and gets its errors
    return sharp(inputPath)
        .extract(cropOptions)  // Crop the image
        .toFile(outputPath)    // Save the cropped image
        .then(() => {
            console.log('Image cropped and saved successfully!');
        });
}

async function convertPngToPdf(pngPath, pdfPath) {
    const browser = await puppeteer.launch(LAUNCH_OPTIONS);
    console.log("Browser launched")
    try {
        const page = await browser.newPage();
        console.log("Browser newpage")

        // Load the image file as data URI
        const imageData = fs.readFileSync(pngPath, 'base64');
        const imageURI = `data:image/png;base64,${imageData}`;

        // Set HTML content with the image
        const htmlContent = `<html><body style="margin:0;">
        <img src="${imageURI}" style="width:100%;height:auto;">
        </body></html>`;

        await page.setContent(htmlContent);
        console.log("set content")
        // Set viewport and PDF size to 1400x788
        await page.setViewport({ width: 1400, height: 835 });
        console.log("set viewport")
        //await page.waitForLoadState('load'); // Ensures full load
        //console.log("page loaded")
        await page.pdf({
            path: pdfPath,
            width: '1400px',
            height: '835px',
            printBackground: true
        });
        console.log("PDF created")
    } finally {
        await browser.close();
    }
}

async function processFilesSequentially() {
    let dirPath = "../"

    // Count signatures and get the name without extension
    let filenames = Array.from(fs.readdirSync(dirPath + "certs/")).map(filename => {
        let parsed = path.parse(filename);
        return parsed.name;
    })
    .filter(name => name !== '.gitignore');


    // The output folders are gitignored, so they do not exist in a fresh checkout (e.g. on GitHub Actions)
    for (const folder of ["pngs", "pngs_cropped", "pdfs"]) {
        fs.mkdirSync(dirPath + folder, {recursive: true});
    }

    let failed = [];
    for (let i = 0; i < filenames.length; i++) {
        console.log("Processing " + filenames.at(i))

        try {
            const inputPath = '../certs/' + filenames.at(i) + '.html';
            const pngPath = '../pngs/' + filenames.at(i) + '.png';
            const croppedPngPath = '../pngs_cropped/' + filenames.at(i) + '.png';
            const pdfPath = '../pdfs/' + filenames.at(i) + '.pdf';

            // Convert HTML to PNG
            console.log("* certificate-generator * Step 3: Building certificate png " + (i + 1) + " out of " + filenames.length);
            await convertHtmlToPng(inputPath, pngPath);
            console.log("Conversion from HTML to PNG for " + filenames.at(i) + " completed!");

            // Crop the image
            console.log("* certificate-generator * Step 4: Building certificate png cropped " + (i + 1) + " out of " + filenames.length);
            await cropImage(pngPath, croppedPngPath);
            console.log("Image cropped: " + filenames.at(i))

            // Convert PNG to PDF
            console.log("* certificate-generator * Step 5: Building certificate pdf " + (i + 1) + " out of " + filenames.length);
            await convertPngToPdf(croppedPngPath, pdfPath);
            console.log("PDF created successfully!");
        } catch (error) {
            console.error('Error processing file ' + filenames.at(i) + ':', error);
            failed.push(filenames.at(i));
        }
    }

    // A non-zero exit code stops certificate-generator.py before uploading or emailing incomplete results
    if (failed.length > 0) {
        console.error(failed.length + " of " + filenames.length + " certificates could not be rendered: " + failed.join(", "));
        process.exitCode = 1;
    }
}



// Call the async function
processFilesSequentially().catch(error => {
    console.error(error);
    process.exitCode = 1;
});
