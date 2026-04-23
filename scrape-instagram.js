const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');
const https = require('https');
const http = require('http');

const HANDLE = 'issa_gomezsaa';
const OUTPUT_FILE = 'instagram-data.json';
const ASSETS_DIR = 'assets';

if (!fs.existsSync(ASSETS_DIR)) fs.mkdirSync(ASSETS_DIR);

function downloadFile(url, dest) {
  return new Promise((resolve, reject) => {
    const file = fs.createWriteStream(dest);
    const protocol = url.startsWith('https') ? https : http;
    protocol.get(url, res => {
      if (res.statusCode === 301 || res.statusCode === 302) {
        file.close();
        return downloadFile(res.headers.location, dest).then(resolve).catch(reject);
      }
      res.pipe(file);
      file.on('finish', () => file.close(resolve));
    }).on('error', err => {
      fs.unlink(dest, () => {});
      reject(err);
    });
  });
}

(async () => {
  console.log(`Scraping Instagram profile @${HANDLE}...`);

  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
    locale: 'es-ES',
    viewport: { width: 1280, height: 900 }
  });

  const page = await context.newPage();

  // Block unnecessary resources for speed
  await page.route('**/*.{woff,woff2,ttf,otf}', r => r.abort());

  try {
    await page.goto(`https://www.instagram.com/${HANDLE}/`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForTimeout(3000);

    // Close cookie/login modals if present
    const closeSelectors = [
      '[aria-label="Close"]',
      'button:has-text("Not now")',
      'button:has-text("Ahora no")',
      'button:has-text("Rechazar")',
      'button:has-text("Decline optional cookies")',
    ];
    for (const sel of closeSelectors) {
      try {
        const btn = page.locator(sel).first();
        if (await btn.isVisible({ timeout: 2000 })) {
          await btn.click();
          await page.waitForTimeout(1000);
        }
      } catch {}
    }

    await page.waitForTimeout(2000);

    // Extract profile data from page
    const data = await page.evaluate(() => {
      const getMeta = (prop) => {
        const el = document.querySelector(`meta[property="${prop}"]`) || document.querySelector(`meta[name="${prop}"]`);
        return el ? el.getAttribute('content') : null;
      };

      // Get profile pic from meta og:image
      const profilePic = getMeta('og:image');
      const description = getMeta('og:description') || '';
      const title = getMeta('og:title') || '';

      // Parse followers/following/posts from description
      // Format: "X Followers, X Following, X Posts"
      const followersMatch = description.match(/([\d,\.]+[KMk]?)\s*Followers?/i) ||
                             description.match(/([\d,\.]+[KMk]?)\s*seguidores?/i);
      const followingMatch = description.match(/([\d,\.]+[KMk]?)\s*Following/i) ||
                             description.match(/([\d,\.]+[KMk]?)\s*siguiendo/i);
      const postsMatch = description.match(/([\d,\.]+[KMk]?)\s*Posts?/i) ||
                         description.match(/([\d,\.]+[KMk]?)\s*publicaciones?/i);

      // Get bio: everything after the stats part or from the description
      let bio = description;
      // Try to get bio from page elements
      const bioEl = document.querySelector('div.-vDIg span') ||
                    document.querySelector('h1 + div span') ||
                    document.querySelector('[data-testid="user-bio"]') ||
                    document.querySelector('section main header section:last-child span');
      if (bioEl) bio = bioEl.innerText;

      // Get full name from title (format: "Full Name (@handle)")
      const nameMatch = title.match(/^(.+?)\s*\(@/);
      const fullName = nameMatch ? nameMatch[1].trim() : title.replace(/•.*$/, '').trim();

      // Check for verified badge
      const verified = !!document.querySelector('[aria-label="Verified"]') ||
                       !!document.querySelector('title')?.textContent?.includes('✓') ||
                       description.includes('verified');

      // Get post images from the grid
      const images = [];
      const imgEls = document.querySelectorAll('article img, div[role="img"] img, ._aagv img');
      imgEls.forEach(img => {
        if (img.src && img.src.includes('instagram') && !img.src.includes('profile')) {
          images.push({ src: img.src, alt: img.alt || '' });
        }
      });

      return {
        handle: window.location.pathname.replace(/\//g, ''),
        fullName,
        bio,
        profilePic,
        followers: followersMatch ? followersMatch[1] : null,
        following: followingMatch ? followingMatch[1] : null,
        posts: postsMatch ? postsMatch[1] : null,
        verified,
        images: images.slice(0, 12),
        rawDescription: description,
        rawTitle: title,
        url: window.location.href,
      };
    });

    console.log('Profile data extracted:');
    console.log(JSON.stringify(data, null, 2));

    // Download profile picture
    if (data.profilePic) {
      console.log('Downloading profile picture...');
      try {
        await downloadFile(data.profilePic, path.join(ASSETS_DIR, 'profile.jpg'));
        data.localProfilePic = `${ASSETS_DIR}/profile.jpg`;
        console.log('Profile picture saved.');
      } catch (e) {
        console.log('Could not download profile picture:', e.message);
      }
    }

    // Download post images
    const localImages = [];
    for (let i = 0; i < Math.min(data.images.length, 9); i++) {
      const img = data.images[i];
      const dest = path.join(ASSETS_DIR, `post-${i + 1}.jpg`);
      try {
        await downloadFile(img.src, dest);
        localImages.push({ ...img, localSrc: dest });
        console.log(`Downloaded post image ${i + 1}`);
      } catch (e) {
        console.log(`Could not download post ${i + 1}:`, e.message);
        localImages.push(img);
      }
    }
    data.localImages = localImages;

    // Take a screenshot for reference
    await page.screenshot({ path: path.join(ASSETS_DIR, 'instagram-screenshot.png'), fullPage: false });

    fs.writeFileSync(OUTPUT_FILE, JSON.stringify(data, null, 2));
    console.log(`\nData saved to ${OUTPUT_FILE}`);
    console.log('Done!');

  } catch (err) {
    console.error('Error during scraping:', err.message);
    // Save whatever we have
    fs.writeFileSync(OUTPUT_FILE, JSON.stringify({ handle: HANDLE, error: err.message }, null, 2));
  } finally {
    await browser.close();
  }
})();
