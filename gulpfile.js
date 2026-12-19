// !/usr/bin/env node
// jshint esversion: 8

const fs = require('fs');
const gulp = require('gulp');
const csso = require('csso');
const replace = require('gulp-replace');
const bundler = require('./bundler.js');

function waitForStream(stream) {
  return new Promise((resolve, reject) => {
    stream.on('finish', resolve);
    stream.on('end', resolve);
    stream.on('error', reject);
  });
}

function bundle({
  filename,
  src = '.',
  dest = './dist'
}) {
  return bundler({
    infile: `${src}/${filename}`,
    outfile: `${dest}/${filename}`
  });
}

function bundle_minify() {
  const INDEX_FILE = 'index.mjs';
  const ENGINE_WORKER_FILE = 'engineWorker.mjs';
  const MATCHMAKING_WORKER_FILE = 'matchmakingWorker.mjs';
  return bundle({
    filename: INDEX_FILE,
    src: '.',
    dest: './dist'
  })
    .then(() => bundle({
      filename: ENGINE_WORKER_FILE,
      src: './ai',
      dest: './dist/ai'
    }))
    .then(() => bundle({
      filename: MATCHMAKING_WORKER_FILE,
      src: './client',
      dest: './dist/client'
    }));
}

async function resources() {
  let gaHtml = '';
  if (process.env.NODE_ENV === 'production') {
    gaHtml = fs.readFileSync('./prod/google_analytics.html', 'utf8');
  }

  fs.mkdirSync('./dist', { recursive: true });
  const css = fs.readFileSync('index.css', 'utf8');
  fs.writeFileSync('./dist/index.css', csso.minify(css).css, 'utf8');

  await Promise.all([
    waitForStream(
      gulp.src('index.html')
        .pipe(replace('<!-- google_analytics -->', gaHtml))
        .pipe(gulp.dest('./dist/'))
    ),
    waitForStream(
      gulp.src('ui/thinking.gif', { encoding: false })
        .pipe(gulp.dest('./dist/ui/'))
    )
  ]);
}

exports.resources = resources;
exports.bundle_minify = bundle_minify;
exports.default = gulp.parallel(bundle_minify, resources);
