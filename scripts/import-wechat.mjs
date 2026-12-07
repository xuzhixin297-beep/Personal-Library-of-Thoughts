import { readFile } from 'node:fs/promises';
import { LibraryStore } from '../lib/store.mjs';

// Curated topic taxonomy (user delegated classification to the curator).
const topicMap = {
  'Z9sUsRqvFn6mxt2wEXd7kw': ['存在与意识'],
  '9nJHsV92jHyED4YUkIQzKg': ['科学与宗教'],
  'Xk3j-TLftHm-K0KwugtSTA': ['人工智能与技术'],
  'eihe9K3k0y-UXbRtSWOQeA': ['性别与关系'],
  '9DzJlRH9sqTSciZ-zep6aA': ['小说创作'],
  'YszhU7LgP9QfjSzQ-BpZUA': ['小说创作'],
  'HwvAZvkVQpT0H4DNNzDhPw': ['小说创作', '存在与意识'],
  '2b-U5uMGUQFzXv3UxxO20A': ['小说创作', '存在与意识'],
  'EcIrvMepN_uYe-SJ8biJBw': ['小说创作', '存在与意识'],
  'ASdsSSyTYg2LZT8hZWiUKw': ['动漫与流行文化'],
  'SUz8wi9qyXRSNV2mxzxlYg': ['物理与科学'],
  'mjAXyRgPyI25jvHnaaUgLQ': ['存在与意识', '人工智能与技术'],
  '9tmFDQZwClyvWfZ_HTDC7w': ['社会与文化'],
  'uBsaitHrv6FP7RyjImsHlg': ['亲情与成长'],
  'shcVcFyaXpXPaobYwXQ4KA': ['动漫与流行文化'],
  'mI4wc0EnHNh4paoe-i8Nhw': ['教育'],
  'THzgCdiblg7hnsMQxD_1Wg': ['小说创作', '社会与文化'],
  'Tqv7hYXoxivSyShgsBIx-g': ['小说创作', '社会与文化'],
  'NaPQzNawbnHtpi8LfXa1wQ': ['小说创作', '社会与文化'],
  '3Awx3Sq3moIu0SZvDPUvWQ': ['小说创作', '存在与意识'],
  '-pvHBaamGiCFKKBrNT7CsA': ['小说创作', '存在与意识'],
  '20yNq23m36kKC_7gk7Cbbg': ['小说创作', '存在与意识'],
};

const fetched = JSON.parse(await readFile('scripts/wechat-fetched.json', 'utf8'));
const file = process.env.DATA_FILE || 'data/library.json';
const store = await new LibraryStore(file).load();

const entries = fetched
  .filter(f => f.body)
  .map(f => ({
    title: f.title,
    body: f.body,
    sourceType: 'wechat',
    sourceUrl: f.sourceUrl,
    publishedAt: f.date,
    topics: topicMap[f.sourceUrl.split('/').pop()] || [],
  }));

const result = await store.import(entries);
console.log(`imported=${result.imported} duplicates=${result.duplicates}`);
console.log(`total entries=${store.entries.length}`);
console.log('topics: ' + store.topics().map(t => `${t.name}(${t.count})`).join(', '));
