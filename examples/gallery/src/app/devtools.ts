import { Component } from '@angular/core';
import { CachrDevtoolsPanel } from 'ngx-cachr/devtools';
import Todos from './todos';

@Component({
  selector: 'app-devtools',
  imports: [CachrDevtoolsPanel, Todos],
  template: `
    <app-todos />
    <ngx-cachr-devtools-panel />
  `,
  styles: `
    ngx-cachr-devtools-panel {
      border: 1px solid light-dark(#dfe2e8, #2c313c);
      border-radius: 8px;
      height: 30rem;
    }
  `,
})
export default class Devtools {}
