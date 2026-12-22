import { Controller, Get, Res } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { Access } from '../auth/auth.guard.js';

/** Serves the dashboard's HTML for each of its own addresses. Assets are static files, registered in main. */
@Controller()
@Access('public')
export class WebController {
  @Get(['/', 'app', 'app/*'])
  page(@Res() reply: FastifyReply): void {
    void reply.header('cache-control', 'no-cache').sendFile('index.html');
  }
}
