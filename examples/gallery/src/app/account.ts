import { DatePipe } from '@angular/common';
import { HttpClient } from '@angular/common/http';
import { Component, inject, signal } from '@angular/core';
import { CacheClient, injectQuery } from 'ngx-cachr';
import { send } from './send';

interface Profile {
  name: string;
  loadedAt: number;
}

@Component({
  selector: 'app-account',
  imports: [DatePipe],
  template: `
    @if (user()) {
      @if (profile.data(); as data) {
        <p>Hello {{ data.name }}! Loaded at {{ data.loadedAt | date: 'mediumTime' }}.</p>
      } @else {
        <p>{{ profile.error() ? 'Could not load your profile.' : 'Loading...' }}</p>
      }
      <button (click)="signOut()">Sign out</button>
    } @else {
      <button (click)="signIn('Ada')">Sign in as Ada</button>
      <button (click)="signIn('Grace')">Sign in as Grace</button>
    }
  `,
})
export default class Account {
  private readonly http = inject(HttpClient);
  private readonly client = inject(CacheClient);

  protected readonly user = signal(localStorage.getItem('user'));

  protected readonly profile = injectQuery(() => ({
    key: ['profile', this.user()],
    loader: ({ key: [, user], abortSignal }) =>
      send(this.http.get<Profile>(`/api/profile/${user}`), abortSignal),
    enabled: this.user() !== null,
    storage: 'local',
  }));

  protected signIn(user: string): void {
    localStorage.setItem('user', user);
    this.user.set(user);
  }

  protected signOut(): void {
    localStorage.removeItem('user');
    this.user.set(null);
    // Leave nothing behind for the next user, neither in memory nor on disk
    this.client.clear();
  }
}
