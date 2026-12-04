/*
 * Copyright (c) 2026 Casual Office. All rights reserved.
 */

import React from 'react';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { afterAll, afterEach, expect, mock, test } from 'bun:test';
import type { FileSource } from '@casualoffice/docs';

GlobalRegistrator.register();
let testLocale: 'en' | 'vi' = 'en';
const translations = {
  en: {
    'home.createNew': 'Create new',
    'home.categoryPersonal': 'Personal',
    'home.templateBlankDocument': 'Blank document',
    'home.templateBlankMarkdown': 'Blank Markdown',
    'home.myFiles': 'My files',
    'home.deleteFile': 'Delete document',
    'home.deleteFileConfirmTitle': 'Delete this document?',
    'home.deleteFileConfirmBody': "“{name}” will be permanently deleted. This can't be undone.",
    'common.cancel': 'Cancel',
    'common.delete': 'Delete',
    'home.workspaceTitle': 'Your workspace',
    'home.myFilesHint': 'Stored on your server — survives refresh and restarts',
  },
  vi: {
    'home.createNew': 'Tạo mới',
    'home.categoryPersonal': 'Cá nhân',
    'home.templateBlankDocument': 'Tài liệu trống',
    'home.templateBlankMarkdown': 'Markdown trống',
    'home.myFiles': 'Tài liệu của bạn',
    'home.workspaceTitle': 'Không gian làm việc của mày',
    'home.myFilesHint': 'Lưu trên máy chủ riêng — vẫn còn sau khi tải lại hoặc khởi động lại',
  },
};
const translateForTest = (key: string, vars?: Record<string, string | number>) => {
  let text = translations[testLocale][key as keyof (typeof translations)['en']] ?? key;
  if (vars) {
    text = text.replace(/\{(\w+)\}/g, (match, name) => (name in vars ? String(vars[name]) : match));
  }
  return text;
};

mock.module('@casualoffice/docs', () => ({
  useTranslation: () => ({ t: translateForTest }),
  AutosaveStatus: () => null,
  DocxEditor: () => null,
  PersonalAuthGate: ({ children }: { children: React.ReactNode }) => children,
  PresenceCluster: () => null,
  UserMenu: () => null,
  convertToDocx: async () => new ArrayBuffer(0),
  createEmptyDocument: () => ({ type: 'document', children: [] }),
  deleteRecentFile: async () => undefined,
  formatFromFilename: () => 'docx',
  formatSize: (size: number) => `${size} B`,
  isForeignFormat: () => false,
  listRecentFiles: async () => [],
  recordRecentFile: async () => undefined,
  useFileSourceAutoSave: () => ({ status: 'idle' }),
}));

const { act, cleanup, fireEvent, render, within } = await import('@testing-library/react');
const { Home } = await import('./Home');

afterEach(() => {
  cleanup();
  testLocale = 'en';
});
afterAll(async () => {
  await new Promise((resolve) => setTimeout(resolve, 0));
  GlobalRegistrator.unregister();
});

test('new cards use the DOCX and Markdown creation seams', async () => {
  const onNewDocument = mock(() => {});
  const onSelectTemplate = mock(() => {});
  const view = render(
    <Home onNewDocument={onNewDocument} onSelectTemplate={onSelectTemplate} onOpenFile={() => {}} />
  );
  await act(async () => {
    await Promise.resolve();
  });
  const createNew = view.getByRole('region', { name: 'Create new' });

  expect(view.getAllByRole('button', { name: 'Blank document — Personal' })).toHaveLength(1);
  expect(view.getAllByRole('button', { name: 'Blank Markdown — Personal' })).toHaveLength(1);

  fireEvent.click(within(createNew).getByRole('button', { name: 'Blank document — Personal' }));
  fireEvent.click(within(createNew).getByRole('button', { name: 'Blank Markdown — Personal' }));

  expect(onNewDocument).toHaveBeenCalledTimes(1);
  expect(onSelectTemplate).toHaveBeenCalledWith(
    expect.objectContaining({
      id: 'blank-markdown',
      source: { kind: 'text', textKind: 'markdown' },
    })
  );
});

test('Vietnamese Home omits redundant intro/helper copy and keeps the requested files label', async () => {
  testLocale = 'vi';
  const fileSource = {
    kind: 'personal',
    label: 'fixture',
    list: async () => [],
  } as unknown as FileSource;
  const view = render(
    <Home
      onNewDocument={() => {}}
      onSelectTemplate={() => {}}
      onOpenFile={() => {}}
      personalFileSource={fileSource}
      locale="vi"
    />
  );
  await act(async () => {
    await Promise.resolve();
  });

  expect(view.getByRole('heading', { name: 'Tài liệu của bạn' })).toBeTruthy();
  expect(view.queryByText('Không gian làm việc của mày')).toBeNull();
  expect(
    view.queryByText('Lưu trên máy chủ riêng — vẫn còn sau khi tải lại hoặc khởi động lại')
  ).toBeNull();
});

test('personal file delete: confirm removes the file via the file source', async () => {
  const deleted: string[] = [];
  let listed = 0;
  const fileSource = {
    kind: 'personal',
    label: 'fixture',
    list: mock(async () => {
      listed += 1;
      return listed === 1 ? [{ id: 'f1', name: 'Thoi.docx', size: 1024 }] : [];
    }),
    delete: mock(async (id: string) => {
      deleted.push(id);
    }),
  } as unknown as FileSource;
  const view = render(
    <Home
      onNewDocument={() => {}}
      onSelectTemplate={() => {}}
      onOpenFile={() => {}}
      personalFileSource={fileSource}
    />
  );
  await act(async () => {
    await Promise.resolve();
  });

  fireEvent.click(view.getByRole('button', { name: 'Delete document' }));
  expect(view.getByRole('dialog')).toBeTruthy();
  expect(view.getByTestId('home-delete-confirm')).toBeTruthy();

  fireEvent.click(within(view.getByRole('dialog')).getByRole('button', { name: 'Delete' }));
  await act(async () => {
    await Promise.resolve();
  });
  await act(async () => {
    await Promise.resolve();
  });

  expect(deleted).toEqual(['f1']);
  expect(view.queryByRole('dialog')).toBeNull();
  expect(view.queryByTestId('personal-file-f1')).toBeNull();
});

test('personal file delete: cancel keeps the file', async () => {
  const fileSource = {
    kind: 'personal',
    label: 'fixture',
    list: async () => [{ id: 'f1', name: 'Thoi.docx', size: 1024 }],
    delete: mock(async () => {
      throw new Error('delete must not run after cancel');
    }),
  } as unknown as FileSource;
  const view = render(
    <Home
      onNewDocument={() => {}}
      onSelectTemplate={() => {}}
      onOpenFile={() => {}}
      personalFileSource={fileSource}
    />
  );
  await act(async () => {
    await Promise.resolve();
  });

  fireEvent.click(view.getByRole('button', { name: 'Delete document' }));
  expect(view.getByRole('dialog')).toBeTruthy();

  fireEvent.click(within(view.getByRole('dialog')).getByRole('button', { name: 'Cancel' }));
  await act(async () => {
    await Promise.resolve();
  });

  expect(view.queryByRole('dialog')).toBeNull();
  expect(view.getByTestId('personal-file-f1')).toBeTruthy();
});

test('personal file delete: Escape closes the dialog without deleting', async () => {
  const fileSource = {
    kind: 'personal',
    label: 'fixture',
    list: async () => [{ id: 'f1', name: 'Thoi.docx', size: 1024 }],
    delete: mock(async () => {
      throw new Error('delete must not run after Escape');
    }),
  } as unknown as FileSource;
  const view = render(
    <Home
      onNewDocument={() => {}}
      onSelectTemplate={() => {}}
      onOpenFile={() => {}}
      personalFileSource={fileSource}
    />
  );
  await act(async () => {
    await Promise.resolve();
  });

  fireEvent.click(view.getByRole('button', { name: 'Delete document' }));
  expect(view.getByRole('dialog')).toBeTruthy();

  fireEvent.keyDown(window.document, { key: 'Escape' });
  await act(async () => {
    await Promise.resolve();
  });

  expect(view.queryByRole('dialog')).toBeNull();
  expect(view.getByTestId('personal-file-f1')).toBeTruthy();
});
