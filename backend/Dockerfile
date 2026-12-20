# Même version de Node que la production (Dockerfile.prod). Node 20 n'est
# plus maintenu depuis avril 2026.
FROM node:24-alpine
WORKDIR /app
COPY package*.json ./
RUN npm install
COPY . .
EXPOSE 3000
CMD ["npm", "run", "dev"]
