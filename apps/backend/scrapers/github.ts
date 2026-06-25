import axios from 'axios'
import dotenv from 'dotenv'
dotenv.config()

export async function scrapeGithub(username: string) {
    const userRepos = await axios.get(`https://api.github.com/users/${username}/repos`,{
        headers:{
            Authorization : `Bearer ${process.env.GITHUB_TOKEN}`
        }
    })
    
    return userRepos.data.map((x: any) => ({
        description: x.description,
        name: x.name,
        fullName: x.full_name,
        starCount: x.stargazers_count
    }))

}