import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isSupportedImageFile, isSupportedVideoFile } from '../src/utils/mediaUtils.ts';
import { SEEDED_INTEREST_GROUP_IDS, filterSeededInterestGroups } from '../src/lib/seededGroupsFilter.ts';
import { buildShareText, registerShareCardHandler, shareContent } from '../src/utils/shareUtils.ts';

function fakeFile(name: string, type: string): File {
  return { name, type, size: 1024 } as unknown as File;
}

test('isSupportedImageFile accepts standard and mobile image formats even with empty MIME', () => {
  assert.equal(isSupportedImageFile(fakeFile('photo.jpg', 'image/jpeg')), true);
  assert.equal(isSupportedImageFile(fakeFile('avatar.png', 'image/png')), true);
  assert.equal(isSupportedImageFile(fakeFile('story.webp', 'image/webp')), true);
  assert.equal(isSupportedImageFile(fakeFile('shot.heic', '')), true);
  assert.equal(isSupportedImageFile(fakeFile('shot.HEIF', 'application/octet-stream')), true);
  assert.equal(isSupportedImageFile(fakeFile('banner.avif', '')), true);
  assert.equal(isSupportedImageFile(fakeFile('logo.svg', 'image/svg+xml')), true);
  assert.equal(isSupportedImageFile(fakeFile('cam.jfif', '')), true);

  assert.equal(isSupportedImageFile(fakeFile('notes.pdf', 'application/pdf')), false);
  assert.equal(isSupportedImageFile(fakeFile('readme.txt', '')), false);
});

test('isSupportedVideoFile accepts mobile video formats even with empty MIME', () => {
  assert.equal(isSupportedVideoFile(fakeFile('clip.mp4', 'video/mp4')), true);
  assert.equal(isSupportedVideoFile(fakeFile('clip.mov', '')), true);
  assert.equal(isSupportedVideoFile(fakeFile('clip.webm', 'application/octet-stream')), true);
  assert.equal(isSupportedVideoFile(fakeFile('photo.jpg', 'image/jpeg')), false);
});

test('SEEDED_INTEREST_GROUP_IDS filtering removes pre-seeded demo groups and keeps user groups', () => {
  for (const id of ['hiking', 'board-games', 'football', 'run-club', 'photo-walk']) {
    assert.equal(SEEDED_INTEREST_GROUP_IDS.has(id), true);
  }
  const filtered = filterSeededInterestGroups([
    { id: 'hiking' },
    { id: 'board-games' },
    { id: 'football' },
    { id: 'run-club' },
    { id: 'photo-walk' },
    { id: 'my-nairobi-crew' },
  ]);
  assert.deepEqual(filtered, [{ id: 'my-nairobi-crew' }]);
});

test('shareContent routes to registered Share Card handler with structured fields and buildShareText formats cleanly', async () => {
  let received: any = null;
  const unregister = registerShareCardHandler((params) => {
    received = params;
  });

  try {
    const ok = await shareContent({
      kind: 'event',
      title: 'Sunset Amapiano',
      subtitle: 'Rooftop vibes in Westlands',
      text: 'Come pull up!',
      location: 'Westlands, Nairobi',
      date: 'Sat, 5 Dec',
      price: 'KES 1,500',
      url: 'https://radapulse.app/?tab=calendar',
    });

    assert.equal(ok, true);
    assert.equal(received?.kind, 'event');
    assert.equal(received?.title, 'Sunset Amapiano');
    assert.equal(received?.location, 'Westlands, Nairobi');
    assert.equal(received?.url, 'https://radapulse.app/?tab=calendar');

    const formatted = buildShareText(received);
    assert.match(formatted, /Sunset Amapiano/);
    assert.match(formatted, /Sat, 5 Dec · Westlands, Nairobi · KES 1,500/);
    assert.match(formatted, /https:\/\/radapulse\.app\/\?tab=calendar/);
  } finally {
    unregister();
  }
});
