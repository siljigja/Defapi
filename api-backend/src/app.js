const express = require('express');
const helmet = require('helmet');
const path = require('node:path');
const fs = require('node:fs');
const cors = require('cors');
const { initStorage } = require('./config/storage');
const { errorHandler } = require('./middlewares/errorHandler');
const authRoutes = require('./routes/authRoutes');
const projectRoutes = require('./routes/projectRoutes');
const scanRoutes = require('./routes/scanRoutes');
const reportRoutes = require('./routes/reportRoutes');

initStorage();

const app = express();

// API 응답 캐싱을 막고 조건부 요청(ETag → 304)을 비활성화
app.disable('etag');
app.use((_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});

app.use(helmet());
app.use(cors());
app.use(express.json({ limit: '2mb' }));
app.use(express.urlencoded({ extended: true }));

app.get('/health', (_req, res) => res.json({ status: 'ok', time: new Date().toISOString() }));

app.use('/api/auth', authRoutes);
app.use('/api/projects', projectRoutes);
app.use('/api', scanRoutes);
app.use('/api', reportRoutes);

app.use('/storage/reports', express.static(path.resolve(process.cwd(), 'storage', 'reports')));

// 프론트엔드 정적 파일 서빙 (빌드된 dist가 있는 경우에만)
const clientDist = path.resolve(process.cwd(), '..', 'frontend', 'dist');
if (fs.existsSync(clientDist)) {
  app.use(express.static(clientDist));
  app.get(/^(?!\/api).*/, (req, res, next) => {
    // 정적 파일이 없으면 404로 넘기기
    if (!req.accepts('html')) return next();
    const indexPath = path.join(clientDist, 'index.html');
    if (fs.existsSync(indexPath)) {
      return res.sendFile(indexPath);
    }
    return next();
  });
}

app.use((_req, res, _next) => res.status(404).json({ message: '요청한 리소스를 찾을 수 없습니다.' }));

app.use(errorHandler);

module.exports = app;

