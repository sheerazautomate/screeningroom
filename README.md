# vCompress Dashboard 🚀

A lightweight, futuristic storage management and screening dashboard designed for the Layyah District Education Office. This tool provides a high-level overview of video storage across different Markaz, audit compliance tracking, and a streamlined "Screening Room" for reviewing school-level content.

## ✨ Features

* **Futuristic UI**: High-contrast, dark-themed interface with custom boot-up animations.
* **Intelligent Fallbacks**: Automatically utilizes local branding assets when dynamic thumbnails are unavailable.
* **Compliance Ready**: Real-time tracking of file sizes, storage quotas, and recent uploads.
* **Performance Focused**: Optimized for low-spec hardware (tested on 4GB RAM systems).

## 🛠 Tech Stack

* **Frontend**: Vanilla HTML5, CSS3 (CSS Grid/Flexbox), and ES6+ JavaScript.
* **Backend Integration**: Supabase (database) and Google Apps Script (middleware).
* **Environment**: Deployed via GitHub Pages for static hosting.

---

## 🏗 System Architecture

This diagram outlines how the dashboard interacts with your data sources to deliver the final user experience.

```mermaid
graph TD
    User((User)) -->|Accesses| GHP[GitHub Pages Dashboard]
    GHP -->|Fetches Data| GAS[Google Apps Script]
    GAS -->|Queries| SB[(Supabase Database)]
    SB -->|Returns JSON| GAS
    GAS -->|Returns JSON| GHP
    
    subgraph "Visual Layer"
    GHP -->|Renders| UI[Futuristic UI & Loading Screen]
    UI -->|Fallback Logic| Assets[Local logo.png]
    end

    subgraph "Data Layer"
    SB -->|Source| Drive[Google Drive Files]
    end

```

---

## 🚀 Getting Started

### Prerequisites

1. **GitHub Pages**: Ensure your repository is set to publish from the `main` branch or `/docs` folder.
2. **Supabase**: Ensure your `config.js` is updated with your valid API keys and project URL.
3. **Assets**: Ensure `logo.png` is placed in the root directory to trigger the fallback logic.

### Deployment

1. Clone this repository to your local machine.
2. Update `config.js` with your production API endpoint.
3. Push to your repository:
```bash
git add .
git commit -m "feat: add futuristic loading screen and logo fallbacks"
git push origin main

```



## 📝 License

This project is part of the vCompress open-source initiative.
