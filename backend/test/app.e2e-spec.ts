import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import { setupApp } from './../src/setup-app';
import { createTestDatabase, type TestDatabase } from './helpers/test-database';

describe('App (e2e)', () => {
  let db: TestDatabase;
  let app: INestApplication<App>;

  beforeAll(async () => {
    db = createTestDatabase();
    // Must be set before AppModule is imported: ConfigModule reads it then.
    process.env.DATABASE_URL = db.url;
    // `.js`: node16/nodenext resolution requires the extension (Jest maps it to .ts).
    const { AppModule } = await import('../src/app.module.js');

    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    setupApp(app);
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
    db?.cleanup();
  });

  it('GET /api/health reports the API and database as up', () => {
    return request(app.getHttpServer())
      .get('/api/health')
      .expect(200)
      .expect({ status: 'ok', database: 'up' });
  });

  it('unknown /api routes return a JSON 404, not the SPA', () => {
    return request(app.getHttpServer())
      .get('/api/does-not-exist')
      .expect(404)
      .expect('Content-Type', /application\/json/);
  });
});
