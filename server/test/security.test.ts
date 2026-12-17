import request from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { createUser, loginLimiter } from '../src/auth.js';
import { testStore } from './helpers.js';

const H = { 'x-requested-with': 'syncbanks' };

describe('entrada a la app', () => {
  const store = testStore();
  const app = createApp(store, { production: false, sessionDays: 1 });
  let cookie: string;

  beforeAll(async () => {
    createUser(store.auth, 'jefe', 'clave-del-jefe-1', { role: 'admin' });
    const res = await request(app).post('/api/auth/login').set(H).send({ username: 'jefe', password: 'clave-del-jefe-1' }).expect(200);
    cookie = res.headers['set-cookie'][0].split(';')[0];
  });

  const login = (username: string, password: string) => request(app).post('/api/auth/login').set(H).send({ username, password });

  it('responde lo mismo para un usuario que no existe y para una contraseña equivocada', async () => {
    const noUser = await login('nadie', 'clave-del-jefe-1').expect(401);
    const noPassword = await login('jefe', 'no-es-la-clave').expect(401);
    expect(noUser.body).toEqual(noPassword.body);
  });

  it('calcula el hash aunque el usuario no exista, para que la demora no delate cuáles existen', async () => {
    // scrypt con estos parámetros (N = 2^15) no baja de unas decenas de milisegundos en ninguna máquina; si la
    // respuesta fuera inmediata, sería porque ni siquiera se intentó comparar la contraseña.
    const start = Date.now();
    await login('nadie-de-nadie', 'cualquier-clave').expect(401);
    expect(Date.now() - start).toBeGreaterThan(20);
  });

  it('no deja que el navegador ni un proxy guarden los datos', async () => {
    const res = await request(app).get('/api/accounts').set('Cookie', cookie).expect(200);
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('la página solo puede cargar lo suyo y nadie la puede meter en un iframe', async () => {
    const res = await request(app).get('/api/auth/me').set('Cookie', cookie).expect(200);
    const csp = res.headers['content-security-policy'];
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("object-src 'none'");
    // helmet por defecto acepta estilos y tipografías de cualquier sitio https:.
    expect(csp).not.toContain('https:');
    expect(res.headers['x-frame-options']).toBe('DENY');
  });

  it('una cookie de sesión mal escrita es solo una sesión que no existe', async () => {
    await request(app).get('/api/accounts').set('Cookie', 'sb_session=%zz').expect(401);
  });

  it('un identificador que no es un número no termina en error interno', async () => {
    await request(app).patch('/api/movements/abc').set(H).set('Cookie', cookie).send({ label: 'x' }).expect(400);
    await request(app).get('/api/movements?accountId=abc').set('Cookie', cookie).expect(400);
    await request(app).delete('/api/categories/0').set(H).set('Cookie', cookie).expect(400);
  });

  it('solo guarda RUT con forma de RUT', async () => {
    await request(app).put('/api/payees/12.345.678-9').set(H).set('Cookie', cookie).send({ name: 'Nombre Ficticio' }).expect(200);
    await request(app).put(`/api/payees/${encodeURIComponent('<script>')}`).set(H).set('Cookie', cookie).send({ name: 'X' }).expect(400);
  });

  it('un nombre de archivo mal codificado no termina en error interno', async () => {
    const res = await request(app)
      .post('/api/imports')
      .set(H)
      .set('Cookie', cookie)
      .set('x-filename', '%zz')
      .set('Content-Type', 'application/octet-stream')
      .send(Buffer.from('esto no es una cartola'));
    expect(res.status).toBe(400);
  });
});

describe('límite de intentos', () => {
  it('cuenta por clave, se olvida al rato y un acierto lo borra', () => {
    const limiter = loginLimiter(3, 50);
    for (let i = 0; i < 3; i++) limiter.fail('ip-1');
    expect(limiter.blocked('ip-1')).toBe(true);
    // Otra clave (otra IP, u otro usuario) tiene su propia cuenta.
    expect(limiter.blocked('ip-2')).toBe(false);
    limiter.reset('ip-1');
    expect(limiter.blocked('ip-1')).toBe(false);
  });

  it('olvida los intentos cuando pasa la ventana', async () => {
    const limiter = loginLimiter(1, 30);
    limiter.fail('jefe');
    expect(limiter.blocked('jefe')).toBe(true);
    await new Promise((r) => setTimeout(r, 40));
    expect(limiter.blocked('jefe')).toBe(false);
  });
});
